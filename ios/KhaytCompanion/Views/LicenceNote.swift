import SwiftUI
import KhaytCore

/// "Not licensed for sale" on a job built from a model whose licence does not
/// allow selling prints — non-commercial, or a bought licence past its last
/// day. The Mac's `LicenceWarning`, on the phone. Shown only when something is
/// known: unknown is not no.
struct LicenceNote: View {
    let problems: [ModelLicence.SaleProblem]

    /// The name and the date each keep their own order: in Arabic a bare
    /// 2025-12-31 is drawn as 31-12-2025.
    nonisolated static func line(_ p: ModelLicence.SaleProblem) -> String {
        let name = "\u{2068}\(p.name)\u{2069}"
        return p.reason == "expired"
            ? L10n.format("licence.expired_line", name, "\u{2066}\(p.until)\u{2069}")
            : L10n.format("licence.nc_line", name)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(L10n.tr("licence.not_for_sale"), systemImage: "exclamationmark.triangle.fill")
                .font(.khayt(14.5, .semibold, relativeTo: .subheadline))
                .foregroundStyle(KhaytDesign.attention)
            ForEach(problems, id: \.id) { p in
                Text(Self.line(p))
                    .font(.khayt(12.5, relativeTo: .caption))
                    .foregroundStyle(KhaytDesign.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(KhaytDesign.attention.opacity(0.10), in: RoundedRectangle(cornerRadius: KhaytDesign.radiusControl))
        .accessibilityElement(children: .combine)
    }
}
