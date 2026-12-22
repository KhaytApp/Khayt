import Foundation

/// The companion's API errors, in the language the app is set to.
///
/// Kept out of `KhaytModels.swift` on purpose — see the note on `KhaytAPIError`.
extension KhaytAPIError: LocalizedError {
    var errorDescription: String? {
        switch self {
        case .notConfigured: return L10n.tr("error.not_configured")
        case .invalidURL: return L10n.tr("error.invalid_url")
        case .unauthorized: return L10n.tr("error.unauthorized")
        case .pinTooShort: return L10n.tr("pair.pin.too_short")
        case .pairByNumberRequired: return L10n.tr("pair.by_number.title")
        case .server(let msg): return msg
        // No answer: plain words, not the system's (J7, `ErrorWords`).
        case .transport(let err): return ErrorWords.transport(err) ?? err.localizedDescription
        }
    }
}
