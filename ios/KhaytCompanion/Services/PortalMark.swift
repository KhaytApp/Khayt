import KhaytCore

/// The customer's page of a published job, after a change made on this phone.
///
/// A computer publishes the page, the phone never does: it says on the job that
/// the page is owed one, in the same write as the change, and the computer that
/// takes the change publishes it and removes the mark (`portal-refresh.js`).
/// The other `portalRepublish*` fields are the computer's own count of tries.
enum PortalMark {
    static func owe(_ order: inout [String: JSONValue]) {
        guard order["cloudPublished"] == .bool(true),
              case .string(let token)? = order["trackingToken"], !token.isEmpty else { return }
        order["portalRepublishOwed"] = .bool(true)
    }
}
