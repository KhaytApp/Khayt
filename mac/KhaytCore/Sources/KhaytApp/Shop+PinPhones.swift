import SwiftUI
import KhaytCore

/// Phones still sending the owner PIN on every request (item 67;
/// ~/Khayt-proposals/pin-phone-grace.md; Figma page 40, node 344:221): the
/// date they must pair by number by, and the list the owner re-pairs from.
/// They send no name, so each is named by what it does send.
struct PinPhone: Identifiable, Equatable {
    let address: String
    var build: String?
    var lastSeen: Date
    var id: String { address }
}

extension Shop {
    /// This Mac's own copy of the date, so a book restored from before it
    /// never gets a later one.
    nonisolated static let pinPhonesLocalKey = "pinPhonesUntil"
    nonisolated static let pinPhonesKept = 50

    /// Stamp `settings.lanApi.pinPhonesUntil` once: the earlier of the book's
    /// and this Mac's own copy, else now + 7 days when pairing by code is on.
    func stampPinPhonesUntil() async {
        let lan: [String: JSONValue] = { if case .object(let o)? = settingsDict["lanApi"] { return o }; return [:] }()
        let book: String? = { if case .string(let s)? = lan[PinPhoneGrace.settingsKey], !s.isEmpty { return s }; return nil }()
        let local = UserDefaults.standard.string(forKey: Self.pinPhonesLocalKey)
        guard let until = PinPhoneGrace.stamp(book: book, local: local, now: Date(),
                                              codeOn: LanConnectorPairing.phoneCodeEnabled) else { return }
        if local != until { UserDefaults.standard.set(until, forKey: Self.pinPhonesLocalKey) }
        guard book != until else { return }
        var next = lan
        next[PinPhoneGrace.settingsKey] = .string(until)
        await saveSettings(["lanApi": .object(next)], opened: ["lanApi": .object(lan)])
    }

    /// The date, as the book holds it.
    var pinPhonesUntil: Date? {
        guard case .object(let lan)? = settingsDict["lanApi"],
              case .string(let s)? = lan[PinPhoneGrace.settingsKey] else { return nil }
        return PinPhoneGrace.parse(s)
    }

    func notePinPhone(_ address: String, build: String?) {
        let now = Date()
        var list = lanPinPhones.filter { now.timeIntervalSince($0.lastSeen) < TimeInterval(PinPhoneGrace.days) * 86_400 }
        if let i = list.firstIndex(where: { $0.address == address }) {
            list[i].lastSeen = now
            if build != nil { list[i].build = build }
        } else {
            list.append(PinPhone(address: address, build: build, lastSeen: now))
        }
        lanPinPhones = Array(list.sorted { $0.lastSeen > $1.lastSeen }.prefix(Self.pinPhonesKept))
    }
}

/// Settings ▸ Online, under Paired phones: drawn only while a phone on the PIN
/// has been seen and a date is set.
struct PinPhonesSection: View {
    let shop: Shop

    var body: some View {
        if let until = shop.pinPhonesUntil, !shop.lanPinPhones.isEmpty {
            let words = shop.words
            let date = words.say(until, Date.FormatStyle(date: .long, time: .omitted))
            let after = Date() >= until
            Section(words.callIt("mac.pinph_title")) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(words.callIt(after ? "mac.pinph_since" : "mac.pinph_by", ["date": .string(date)]))
                        .font(.callout.weight(.semibold))
                    Text(words.callIt(after ? "mac.pinph_why_after" : "mac.pinph_why"))
                        .font(.caption)
                }
                .foregroundStyle(Khayt.attention)
                .fixedSize(horizontal: false, vertical: true)
                ForEach(shop.lanPinPhones) { phone in
                    HStack(spacing: 12) {
                        Text(phone.address).font(.callout.weight(.medium)).textSelection(.enabled)
                        if let build = phone.build {
                            Text(words.callIt("mac.pinph_build", ["b": .string(build)]))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        Text(words.callIt("mac.pinph_seen", ["when": .string(
                            words.say(phone.lastSeen, Date.FormatStyle(date: .abbreviated, time: .shortened)))]))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Text(words.callIt("mac.pinph_how")).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(words.callIt("mac.pair_open")) { shop.openPairing() }
            }
        }
    }
}
