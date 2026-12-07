import SwiftUI
import KhaytCore

/// Phones still sending the owner PIN on every request (item 67;
/// ~/Khayt-proposals/pin-phone-grace.md; Figma page 40, node 344:221): the
/// date they must pair by number by, and the list the owner re-pairs from.
/// They send no name, so each is named by what it does send.
struct PinPhone: Identifiable, Equatable, Codable {
    let address: String
    var build: String?
    var lastSeen: Date
    var id: String { address }
}

extension Shop {
    /// This Mac's own copy of the date, so a book restored from before it
    /// never gets a later one.
    ///
    /// V2 (#3106 re-check): a Mac that ran the first build of this stamped its
    /// copy BEFORE the book write (which never landed), and an early stale date
    /// must never win the earlier-wins rule. A new key starts clean.
    nonisolated static let pinPhonesLocalKey = "pinPhonesUntilV2"
    /// The owner's list, kept across relaunches: after the date these phones
    /// are refused before the PIN is read, so they could never be listed again.
    nonisolated static let pinPhonesSeenKey = "pinPhonesSeenV1"
    nonisolated static let pinPhonesKept = 50

    /// Stamp `settings.lanApi.pinPhonesUntil` once: the earlier of the book's
    /// and this Mac's own copy, else now + 7 days when pairing by code is on.
    ///
    /// Written STRAIGHT INTO THE BOOK inside the write chain, as the calendar
    /// token is (#3106 review 1): a settings save rebuilds `lanApi` from the
    /// form's fields and dropped this key, so the book never held the date and
    /// every LAN start did a whole settings save. The rule is decided again on
    /// the book as it is inside the write. This Mac's own copy is written only
    /// AFTER the book write succeeded, so a failed write never leaves a date
    /// here that the book does not have. A second start writes nothing.
    func stampPinPhonesUntil() async {
        if lanPinPhones.isEmpty { lanPinPhones = Self.loadPinPhones() }
        let local = UserDefaults.standard.string(forKey: Self.pinPhonesLocalKey)
        let codeOn = LanConnectorPairing.phoneCodeEnabled
        let now = Date()
        guard let build = source.build else {
            pinPhonesStamp = PinPhoneGrace.stamp(book: Self.bookPinPhonesUntil(settingsDict), local: local, now: now, codeOn: codeOn)
            return
        }
        let held: String?
        do {
            // lock: system — the date phones on the PIN must pair by number by (item 67).
            held = try await StoreWriter.updateOffMain(build) { root -> String? in
                var settings: [String: JSONValue] = [:]
                if case .object(let s)? = root["settings"] { settings = s }
                let book = Self.bookPinPhonesUntil(settings)
                // Nothing to write: thrown, so the book is not rewritten on
                // every LAN start (the write chain has no "unchanged" path).
                guard let until = PinPhoneGrace.stamp(book: book, local: local, now: now, codeOn: codeOn) else {
                    throw AlreadyStamped(value: nil)
                }
                guard book != until else { throw AlreadyStamped(value: until) }
                var lanApi: [String: JSONValue] = [:]
                if case .object(let l)? = settings["lanApi"] { lanApi = l }
                lanApi[PinPhoneGrace.settingsKey] = .string(until)
                settings["lanApi"] = .object(lanApi)
                root["settings"] = .object(settings)
                return until
            }
        } catch let already as AlreadyStamped {
            held = already.value
        } catch {
            // The book was not written: the server holds no date and this Mac's
            // copy is left as it was.
            pinPhonesStamp = nil
            return
        }
        pinPhonesStamp = held
        if let held, local != held { UserDefaults.standard.set(held, forKey: Self.pinPhonesLocalKey) }
    }

    /// The book already holds the date (or there is none to hold): the write
    /// is abandoned, and this is what the book has.
    struct AlreadyStamped: Error { let value: String? }

    nonisolated static func bookPinPhonesUntil(_ settings: [String: JSONValue]) -> String? {
        guard case .object(let lan)? = settings["lanApi"],
              case .string(let s)? = lan[PinPhoneGrace.settingsKey], !s.isEmpty else { return nil }
        return s
    }

    /// The date, as stamped at the last LAN start.
    var pinPhonesUntil: Date? { pinPhonesStamp.flatMap(PinPhoneGrace.parse) }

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
        Self.savePinPhones(lanPinPhones)
    }

    /// A phone at this address signed a request: it paired by number.
    func forgetPinPhone(_ address: String) {
        guard lanPinPhones.contains(where: { $0.address == address }) else { return }
        lanPinPhones.removeAll { $0.address == address }
        Self.savePinPhones(lanPinPhones)
    }

    nonisolated static func loadPinPhones(_ defaults: UserDefaults = .standard) -> [PinPhone] {
        guard let data = defaults.data(forKey: pinPhonesSeenKey),
              let list = try? JSONDecoder().decode([PinPhone].self, from: data) else { return [] }
        let now = Date()
        return list.filter { now.timeIntervalSince($0.lastSeen) < TimeInterval(PinPhoneGrace.days) * 86_400 }
    }

    nonisolated static func savePinPhones(_ list: [PinPhone], _ defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(list) { defaults.set(data, forKey: pinPhonesSeenKey) }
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
