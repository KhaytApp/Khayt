import Foundation

/// What a failed request says to the person (UI review Dec 13, J7). A
/// server's own refusal (the Mac's signed reason, a cloud refusal) is said as
/// today; a request that never got an answer says so in plain words instead
/// of the system's ("The request timed out.", "An SSL error has occurred…").
///
/// Two kinds, because "Nothing was saved" must be true when it is said:
/// - it never left (no connection, no such host, the secure connection
///   refused): nothing was saved;
/// - it left and no answer came (a timeout, the connection dropped): the Mac
///   may have saved it (the B2 "lost reply" case), so the person checks
///   before trying again.
/// Each for the Mac, or for Khayt Cloud when the request went there.
enum ErrorWords {

    /// Everything else as before: the error's own words (a refusal's reason).
    nonisolated static func say(_ error: Error) -> String {
        transport(error) ?? error.localizedDescription
    }

    /// The plain words for a request that got no answer; nil for anything else.
    nonisolated static func transport(_ error: Error, cloudHost: String? = cloudHost()) -> String? {
        guard let url = urlError(error) else { return nil }
        let cloud = cloudHost.map { host in url.failingURL?.host() == host } ?? false
        if neverLeft.contains(url.code) { return L10n.tr(cloud ? "error.cloud_no_answer" : "error.mac_no_answer") }
        if mayHaveArrived.contains(url.code) { return L10n.tr(cloud ? "error.cloud_no_answer_maybe" : "error.mac_no_answer_maybe") }
        if url.code == .userAuthenticationRequired { return L10n.tr("error.unauthorized") }
        return nil
    }

    /// Never reached the host: nothing was saved there.
    nonisolated static let neverLeft: Set<URLError.Code> = [
        .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .notConnectedToInternet,
        .internationalRoamingOff, .dataNotAllowed, .callIsActive,
        .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
        .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot, .clientCertificateRejected,
        .clientCertificateRequired, .appTransportSecurityRequiresSecureConnection,
    ]

    /// Sent, and no answer came: it may have been saved.
    nonisolated static let mayHaveArrived: Set<URLError.Code> = [
        .timedOut, .networkConnectionLost, .badServerResponse, .cannotParseResponse, .zeroByteResource,
    ]

    nonisolated private static func urlError(_ error: Error) -> URLError? {
        if let url = error as? URLError { return url }
        if case KhaytAPIError.transport(let inner)? = error as? KhaytAPIError { return urlError(inner) }
        return nil
    }

    nonisolated private static func cloudHost() -> String? {
        CloudSession.load().flatMap { URL(string: $0.url)?.host() }
    }
}
