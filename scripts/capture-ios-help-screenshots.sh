#!/usr/bin/env bash
# The help articles' iPhone screenshots (khayt-website draft #210), captured from a DEBUG build of
# the iPhone app in the simulator with sample data only — the sample shop, the pairing screen's
# sample summary, a sample print — never anyone's book. Run by .github/workflows/ios-help-screenshots.yml
# on a GitHub runner; nothing here is meant for anyone's own computer, and nothing is published.
#
#   APP=<KhaytCompanion.app> UDID=<booted iOS 27 simulator> OUT=<dir> scripts/capture-ios-help-screenshots.sh
#
# Writes <OUT>/<lang>/<slot>.png and <OUT>/manifest.json (slot → article, screen, caption, files,
# sizes), as scripts/capture-help-screenshots.mjs does for the desktop, so the Website lane can give
# each slot its `img`. A slot that could not be captured is left out of `files` and said in `notes`.
#
# The slots and how each is reached (DEBUG launch flags, KhaytCompanionApp.openForScreenshots):
#   iphone-away-strip     -KhaytSampleShop YES -KhaytAwayShot 3: the book on the phone, the Mac out of
#                         reach (a TEST-NET address), three changes waiting.
#   iphone-paired         -KhaytPairStep copied: the pairing screen once the book is copied.
#   iphone-live-activity  -KhaytSampleShop YES -KhaytLiveDemo printing, then the simulator is locked
#                         (Cmd-L to its window: GUI scripting, which the runner allows) and the Lock
#                         Screen photographed. Best effort: said in `notes` when the card never shows.
# The Home Screen widgets (#210's fourth iPhone slot) are not here: placing a widget on the
# simulator's Home Screen needs touches on the jiggle-mode editor, which no tool drives reliably.
set -uo pipefail

: "${APP:?APP=<path to KhaytCompanion.app>}" "${UDID:?UDID=<simulator udid>}" "${OUT:?OUT=<output dir>}"
LANGS=${KHAYT_SHOTS_LANGS:-"en ar"}
BUNDLE=com.khaytapp.companion
mkdir -p "$OUT"
NOTES="$OUT/.notes"; : > "$NOTES"
note() { echo "$*" | tee -a "$NOTES"; }

fresh_install() {
  xcrun simctl terminate "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
  xcrun simctl uninstall "$UDID" "$BUNDLE" >/dev/null 2>&1 || true
  xcrun simctl install "$UDID" "$APP"
  # The app lock off: a phone holding a real shop's book locks by default (AppLockRule), and the
  # away strip is shot as one. A Bool from the launch line arrives as a string, so it is written here.
  xcrun simctl spawn "$UDID" defaults write "$BUNDLE" khayt.lock.choice -bool NO
}

lang_flags() {
  case "$1" in
    ar) echo '-AppleLanguages (ar) -AppleLocale ar_SA' ;;
    *)  echo '-AppleLanguages (en) -AppleLocale en_US' ;;
  esac
}

# The system language too: the Lock Screen card is drawn by the widget extension, which follows the
# system's language, not the app's -AppleLanguages. Takes a reboot.
system_lang() {
  local lang=$1 locale=en_US
  [ "$lang" = ar ] && locale=ar_SA
  xcrun simctl spawn "$UDID" defaults write -g AppleLanguages -array "$lang" en
  xcrun simctl spawn "$UDID" defaults write -g AppleLocale -string "$locale"
  xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
  xcrun simctl boot "$UDID" >/dev/null 2>&1 || true
  xcrun simctl bootstatus "$UDID" -b >/dev/null
}

shoot() { # lang slot
  mkdir -p "$OUT/$1"
  xcrun simctl io "$UDID" screenshot --type=png "$OUT/$1/$2.png" >/dev/null 2>&1 \
    && echo "  $1/$2.png" || note "$1/$2: screenshot failed"
}

app_shot() { # lang slot flags...
  local lang=$1 slot=$2; shift 2
  fresh_install
  # The real clock, not 9:41: the strip says "as of" the time the book was taken, and the greeting
  # follows the hour. The workflow gives the runner a mid-morning time zone.
  xcrun simctl status_bar "$UDID" override --batteryState charged --batteryLevel 100 \
    --wifiBars 3 --cellularBars 4 >/dev/null 2>&1 || true
  # shellcheck disable=SC2046
  xcrun simctl launch "$UDID" "$BUNDLE" "$@" $(lang_flags "$lang") >/dev/null
  sleep "${KHAYT_SHOTS_WAIT:-8}"
  shoot "$lang" "$slot"
}

# The Lock Screen: the simulator's window (Device Hub in Xcode 27, Simulator before it) takes Cmd-L.
simulator_app() {
  local dev; dev=$(xcode-select -p)
  for a in "$dev/../Applications/DeviceHub.app" "$dev/Applications/DeviceHub.app" \
           "$dev/Applications/Simulator.app"; do
    [ -d "$a" ] && { echo "$a"; return; }
  done
}

lock_shot() { # lang
  local lang=$1 slot=iphone-live-activity app name tries
  app=$(simulator_app)
  [ -n "$app" ] || { note "$lang/$slot: no DeviceHub.app or Simulator.app under $(xcode-select -p)/.."; return; }
  name=$(defaults read "$app/Contents/Info" CFBundleName 2>/dev/null || basename "$app" .app)
  for tries in 1 2 3; do
    system_lang "$lang"
    open -a "$app" --args -CurrentDeviceUDID "$UDID"
    sleep 6
    fresh_install
    # The real clock (no time override): the card says "Ends 10:53", which a frozen 9:41 contradicts.
    xcrun simctl status_bar "$UDID" clear >/dev/null 2>&1 || true
    # shellcheck disable=SC2046
    xcrun simctl launch "$UDID" "$BUNDLE" -KhaytSampleShop YES -KhaytLiveDemo printing $(lang_flags "$lang") >/dev/null
    sleep 8
    osascript -e "tell application \"$name\" to activate" \
              -e 'delay 1' \
              -e 'tell application "System Events" to keystroke "l" using command down' 2>&1 | tee -a "$NOTES.osa"
    # The card arrives seconds after the lock. Keep the last frame either way, and look at it.
    sleep 15
    mkdir -p "$OUT/$lang"
    xcrun simctl io "$UDID" screenshot --type=png "$OUT/$lang/$slot.try$tries.png" >/dev/null 2>&1
    if python3 "$(dirname "$0")/ios-shot-has-card.py" "$OUT/$lang/$slot.try$tries.png"; then
      mv "$OUT/$lang/$slot.try$tries.png" "$OUT/$lang/$slot.png"
      rm -f "$OUT/$lang/$slot".try*.png
      echo "  $lang/$slot.png (try $tries)"
      return
    fi
    echo "  $lang/$slot: no card on try $tries"
  done
  note "$lang/$slot: the Lock Screen card never showed in 3 tries; the last frames are kept as $slot.try*.png"
}

xcrun simctl bootstatus "$UDID" -b >/dev/null
for lang in $LANGS; do
  echo "$lang:"
  app_shot "$lang" iphone-away-strip -KhaytSampleShop YES -KhaytAwayShot 3 -KhaytTab home
  app_shot "$lang" iphone-paired -KhaytPairStep copied
done
if [ "${KHAYT_SHOTS_LOCK:-1}" = 1 ]; then
  for lang in $LANGS; do lock_shot "$lang"; done
fi

python3 - "$OUT" <<'PY'
import json, os, subprocess, sys, datetime
out = sys.argv[1]
SLOTS = [
  dict(key='iphone-away-strip', article='help/iphone-away',
       screen='iPhone: The strip at the top: working from the book, with changes waiting',
       caption='The strip says how old the book is and how many changes are waiting.'),
  dict(key='iphone-paired', article='help/iphone',
       screen='iPhone: The phone’s pairing screen, connected', caption='The phone once it is paired.'),
  dict(key='iphone-live-activity', article='help/notifications',
       screen='iPhone: A print on the Lock Screen (Live Activity)', caption='A running print on the Lock Screen.'),
  dict(key='iphone-widgets', article='help/notifications',
       screen='iPhone: The Khayt Queue and Khayt Money widgets', caption='The two home-screen widgets.'),
]
def size(p):
    r = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', p], capture_output=True, text=True).stdout
    v = {l.split(':')[0].strip(): int(l.split(':')[1]) for l in r.splitlines()[1:] if ':' in l}
    return v.get('pixelWidth'), v.get('pixelHeight')
notes = [l.strip() for l in open(os.path.join(out, '.notes'), encoding='utf-8') if l.strip()]
manifest = dict(generatedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(), app='iphone',
                device='iPhone 18 Pro simulator, iOS 27.0', scale=3, slots=[], notes=notes)
for s in SLOTS:
    e = dict(s, files={})
    for lang in ('en', 'ar'):
        p = os.path.join(out, lang, s['key'] + '.png')
        if os.path.exists(p):
            w, h = size(p)
            e['files'][lang] = dict(file=f'{lang}/{s["key"]}.png', width=w, height=h)
    if s['key'] == 'iphone-widgets':
        manifest['notes'].append('iphone-widgets: not captured here (a Home Screen widget cannot be placed headlessly); needs a phone.')
    manifest['slots'].append(e)
json.dump(manifest, open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(json.dumps(manifest, ensure_ascii=False, indent=2))
PY
rm -f "$NOTES"
