import Foundation
import KhaytCore

extension Shop {
    /// Write the ZATCA switch an older book never stored, as this Mac has just read it (`ZatcaPaper.said`),
    /// so everything that reads the book itself (a new invoice's stamp, a credit note's mark, a job made
    /// over the network, a phone's copy) sees what the papers and Settings do. Once per book. Not owned,
    /// or a disk that said no: the reading stays in memory and the next load tries again.
    func writeZatcaSwitch(_ build: StoreReader.Build) async {
        // lock: system — background: a switch the book lacks, given at load as Settings shows it; no person's action.
        try? await StoreWriter.updateOffMain(build) { root in
            guard let said = ZatcaPaper.said(Self.settings(root)) else { throw NothingToWrite() }
            root["settings"] = .object(said)
        }
    }
}
