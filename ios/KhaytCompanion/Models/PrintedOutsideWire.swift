import Foundation

/// "Printed outside Khayt" (Figma page 29 frame 6): what the phone reads off
/// the wire, on its own so `scripts/ios-contract.sh` can decode the server's
/// real answers with these same types (it compiles this file, not the
/// screens). The rules and the words are `Services/PrintedOutside.swift`.
enum PrintedOutside {

    /// One ended print in the printer's own history. No paths: the server
    /// keeps those.
    struct Print: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let filename: String?
        /// Moonraker's word for how the PRINT ended (`completed`,
        /// `cancelled`, `error`), not a job's status.
        let status: String
        let endedAt: Date?
        let durationS: Double?
        let timelapse: Lapse?

        struct Lapse: Decodable, Equatable, Sendable { let sizeBytes: Int? }

        private enum CodingKeys: String, CodingKey { case id, filename, status, endedAt, durationS, timelapse }

        init(id: String, filename: String?, status: String, endedAt: Date?, durationS: Double?, timelapse: Lapse?) {
            self.id = id; self.filename = filename; self.status = status
            self.endedAt = endedAt; self.durationS = durationS; self.timelapse = timelapse
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            // Moonraker's job ids are hex strings; a number is read as one too.
            if let s = try? c.decode(String.self, forKey: .id) { id = s }
            else { id = String(try c.decode(Int.self, forKey: .id)) }
            filename = try? c.decodeIfPresent(String.self, forKey: .filename)
            status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? ""
            durationS = try? c.decodeIfPresent(Double.self, forKey: .durationS)
            timelapse = try? c.decodeIfPresent(Lapse.self, forKey: .timelapse)
            endedAt = Self.when(c)
        }

        /// Epoch seconds (Moonraker's `end_time`), epoch milliseconds, or ISO
        /// 8601: the route's shape is new, so any of the three is read.
        private static func when(_ c: KeyedDecodingContainer<CodingKeys>) -> Date? {
            if let n = try? c.decode(Double.self, forKey: .endedAt), n > 0 {
                return Date(timeIntervalSince1970: n > 100_000_000_000 ? n / 1000 : n)
            }
            if let s = try? c.decode(String.self, forKey: .endedAt) {
                let f = ISO8601DateFormatter()
                f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                if let d = f.date(from: s) { return d }
                f.formatOptions = [.withInternetDateTime]
                return f.date(from: s)
            }
            return nil
        }

        /// Ended prints only: a running one is not offered.
        var hasEnded: Bool { ["completed", "cancelled", "error"].contains(status) }
    }

    /// `GET /api/machines/:id/history`, as `lib/lan-rest.js historyBody`
    /// writes it: `{prints: [...]}`.
    struct HistoryAnswer: Decodable, Sendable {
        let prints: [Print]
    }

    /// `POST /api/orders/:id/printed-outside` answered:
    /// `{ok, order: {id, status, machineId, machine}, timelapseKept}`.
    struct KeptAnswer: Decodable, Sendable {
        struct Order: Decodable, Sendable {
            let id: String
            let status: String?
            let machineId: String?
        }
        let ok: Bool
        let order: Order?
        let timelapseKept: Bool?
    }
}
