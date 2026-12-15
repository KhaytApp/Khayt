import Foundation
import Testing
@testable import KhaytApp

/// UI review C2b (Figma page 51, frame 409:310): the Mac's text moves off the
/// macOS text styles and onto the five roles, screen by screen.
///
/// `.caption`, `.callout`, `.headline` and the rest are AppKit's sizes, not
/// Khayt's: callout is 12, caption 10, headline a bold 13, so a screen set in
/// them sits between the roles and the hierarchy blurs. The mapping is
///
///   largeTitle, title                       -> hero
///   title2, title3, headline                -> title   (a row's bold line: body, semibold)
///   body, callout                           -> body
///   subheadline, footnote, caption, caption2 -> caption
///
/// There were 2,341 of them in 244 files when C2b began (Dec 15 2026). The
/// allowlist below holds each file to its count. It only goes down: a file
/// that gains a style fails, and a file that loses one fails too until its
/// number here is lowered, so the list never holds slack a new style could
/// hide in. A file not listed is allowed none. When every file is at zero the
/// list is empty and this is a plain ban.
@MainActor
struct TextStyleRatchetTests {

    static let styles = #"(?:Font)?\.(largeTitle|title3|title2|title|headline|subheadline|body|callout|footnote|caption2|caption)(?![A-Za-z0-9_])(?!\s*\()"#

    /// The macOS text styles on a file's `.font(` lines. A role passed to
    /// TypeScale (`eyebrow(.caption)`, `role: .title`) is Khayt's, not AppKit's.
    static func count(_ text: String) -> Int {
        let style = try! Regex(styles)
        let roleArg = try! Regex(#"(eyebrow\(|figure\(|TypeScale\.font\(|role: |tracking\()\s*$"#)
        var n = 0
        for line in text.components(separatedBy: "\n") where line.contains(".font(") {
            for m in line.matches(of: style) {
                if m.range.lowerBound > line.startIndex {
                    let before = line[line.index(before: m.range.lowerBound)]
                    if before.isLetter || before.isNumber || before == "_" || before == "." { continue }
                }
                if line[..<m.range.lowerBound].contains(roleArg) { continue }
                n += 1
            }
        }
        return n
    }

    @Test("the counter sees styles, not roles")
    func counter() {
        #expect(Self.count("Text(a).font(.caption)") == 1)
        #expect(Self.count("Text(a).font(.callout.weight(.medium)).foregroundStyle(.secondary)") == 1)
        #expect(Self.count("Text(a).font(x ? .caption.weight(.semibold) : .caption)") == 2)
        #expect(Self.count("Text(a).font((c ? Font.callout : .title3).weight(.bold))") == 2)
        #expect(Self.count("Text(a).font(TypeScale.caption())") == 0)
        #expect(Self.count("Text(a).font(TypeScale.eyebrow(.caption))") == 0)
        #expect(Self.count("Text(a).font(TypeScale.figure(.title, weight: .bold))") == 0)
        #expect(Self.count(".toolbar(removing: .title)") == 0)
    }

    @Test("macOS text styles only go down")
    func ratchet() {
        var grew: [String] = []
        var lower: [String] = []
        for (name, text) in DesignSpecTests.sources {
            let n = Self.count(text), allowed = Self.allowed[name] ?? 0
            if n > allowed { grew.append("\(name): \(n) > \(allowed)") }
            if n < allowed { lower.append("\(name): \(allowed) -> \(n)") }
        }
        #expect(grew.isEmpty, "use a TypeScale role, not a macOS text style: \(grew)")
        #expect(lower.isEmpty, "lower the allowlist: \(lower)")
        let names = Set(DesignSpecTests.sources.map(\.name))
        let gone = Self.allowed.keys.filter { !names.contains($0) }.sorted()
        #expect(gone.isEmpty, "drop from the allowlist: \(gone)")
    }

    @Test("the screens C2b has moved hold none")
    func moved() {
        for name in Self.moved {
            let text = DesignSpecTests.sources.first { $0.name == name }?.text
            #expect(text != nil, "\(name)")
            #expect(Self.count(text ?? "") == 0, "\(name)")
            #expect(Self.allowed[name] == nil, "\(name)")
        }
    }

    /// Screen 1: Today, the job page and the sidebar (reviewed in C1, C3 and C4).
    static let moved = ["Dashboard.swift", "TodayCards.swift", "TodayPieces.swift", "JobPage.swift",
                        "JobActions.swift", "OrderInspector.swift", "InvoiceBlock.swift", "Sidebar.swift",
                        // Screen 2: the shop floor (Machines, Upkeep, Inventory).
                        "ShopFloor.swift", "MachineBand.swift",
                        // Screen 3: the Library (grid, list, inspector, stacks, smart folders, health).
                        "LibraryInspector.swift", "LibraryGrid.swift", "LibraryList.swift", "LibraryFilterBar.swift",
                        "LibraryPhoto.swift", "LibraryStackSection.swift", "LibrarySmartFolders.swift",
                        "LibraryGroupMove.swift", "LibraryHealthView.swift",
                        // Screen 4: Reports (the P&L controls, machine profit, best use of a printer, trend and filament cards).
                        "Reports.swift", "MachineProfit.swift", "ProfitPerHour.swift", "PnlControls.swift",
                        "ParityReportCards.swift",
                        // Screen 5: the rest of Reports (the analytics cards: money, time, machines, customers, quality).
                        "BreakEven.swift", "CashFlow.swift", "CycleTime.swift", "OnTime.swift", "WasteTrend.swift",
                        "Capacity.swift", "ClientRetention.swift", "MaintenanceCost.swift", "QuoteFunnel.swift",
                        "RatingTrend.swift", "SurveySummary.swift", "ClientSources.swift", "ClientValue.swift",
                        "CustomReport.swift", "CustomerMix.swift", "Downtime.swift", "MachineReliability.swift",
                        "MachineValue.swift", "Quality.swift", "Throughput.swift", "ProductProfit.swift",
                        "Trends.swift", "LocationPl.swift", "MaterialCost.swift",
                        // Batch 6: Settings (every pane but the connectors', which are batch 7).
                        "SettingsWindow.swift", "ShopPagesSettings.swift", "QuoteFormEmbedSection.swift",
                        "CloudLibrarySettings.swift", "MoneySettingsSections.swift", "ApiTokensSettings.swift",
                        "OffsiteBackupSettings.swift", "WhatsAppBusinessSettings.swift",
                        "LibraryLocationSettings.swift", "CloudDeletionSettings.swift", "CloudPlanSettings.swift",
                        "EmailSettings.swift", "LocationsSection.swift", "TeamSettings.swift",
                        "ExpenseCategories.swift", "FixedCostsSettings.swift", "NtfySettings.swift",
                        "PrinterRoles.swift", "TemplatesSection.swift", "BrowserHostSettings.swift",
                        "PayLinkSettings.swift", "PrinterWebhookToken.swift", "TelegramSettings.swift",
                        "BnplSettings.swift", "CarrierSettings.swift", "StoreLinesSection.swift",
                        // Batch 7: online (connectors, connected apps, the web store, Khayt Cloud, the customer portal, messages).
                        "ConnectorSettings.swift", "OnlineOrdersSheet.swift", "OnlinePane.swift",
                        "IntegrationSettings.swift", "ConnectedAppsScreen.swift", "CloudCheckSheet.swift",
                        "WebStore.swift", "Shop+ConnectedApps.swift", "Shop+ConnectorLastSent.swift",
                        "CloudSignInSheet.swift", "Shop+ConnectorConfirm.swift", "PortalSheets.swift",
                        "Integrations.swift", "Shop+CloudCheckout.swift", "PortalQuestionViews.swift",
                        "WebSaveViews.swift", "WhatsAppJobRow.swift", "WhatsAppReports.swift", "WebSaveAttach.swift",
                        "CloudPane.swift", "PortalCrossShopSetting.swift", "ConnectorSection.swift",
                        "CampaignSheet.swift", "MessageSheet.swift", "DraftMessageSheet.swift",
                        "SyncLossesSheet.swift",
                        // Batch 8: Vault, MakerRun, the catalogue and products, and the library's studios and viewers.
                        "VaultProductsSheet.swift", "MakerRunBrowser.swift", "MakerRunPublish.swift",
                        "VaultLinksSheet.swift", "VaultShareSheet.swift", "Shop+VaultLapse.swift",
                        "Shop+VaultOnly.swift", "ProductSheet.swift", "ProductRates.swift", "ProductPictures.swift",
                        "Catalogue.swift", "Kits.swift", "HueForgeStudio.swift", "ColourStudio.swift",
                        "ModelOrbit.swift", "ModelViewer.swift", "ModelConsumables.swift", "PickModelSheet.swift",
                        "CategoryMenu.swift", "Portfolio.swift", "BundleExportOptions.swift"]

    static let allowed: [String: Int] = [
        "ActiveCountSender.swift": 2,
        "ActivityLogSheet.swift": 3,
        "AskTheBook.swift": 3,
        "BannerParts.swift": 1,
        "Banners.swift": 2,
        "BatchConvertSheet.swift": 4,
        "BatchSheet.swift": 13,
        "BillSheet.swift": 4,
        "BillsCard.swift": 2,
        "BnplLinkSheet.swift": 7,
        "BulkBars.swift": 9,
        "Calculator.swift": 23,
        "CalculatorFromModel.swift": 2,
        "CalibrationAssistant.swift": 10,
        "Camera.swift": 3,
        "CarePlanSheet.swift": 20,
        "CarryAfterVoidSheet.swift": 4,
        "ChamberLight.swift": 4,
        "ColourPlanSheet.swift": 19,
        "CompletionSheet.swift": 11,
        "ConsumableSheet.swift": 3,
        "ConvertSheet.swift": 26,
        "Craft.swift": 4,
        "CustomerEraseSheet.swift": 7,
        "CustomerRecords.swift": 4,
        "CustomerSheet.swift": 15,
        "CustomersTable.swift": 23,
        "DepositAuditSheet.swift": 9,
        "Detail.swift": 2,
        "DropObjectSheet.swift": 6,
        "DuplicateCompareView.swift": 9,
        "EditJobSheet.swift": 3,
        "EditPartSheet.swift": 7,
        "FeedbackSheet.swift": 7,
        "FigureSourceLabel.swift": 1,
        "FilamentUsed.swift": 2,
        "FindPrintersSheet.swift": 5,
        "GiftCardSheet.swift": 2,
        "GroupMenu.swift": 13,
        "HelpWindow.swift": 2,
        "ImportKey.swift": 7,
        "ImportRequestSheet.swift": 18,
        "ImportReviewSheet.swift": 11,
        "IntakeSheet.swift": 14,
        "InternetUse.swift": 1,
        "InvoiceSheet.swift": 4,
        "JobSheet.swift": 13,
        "JobsLayoutPicker.swift": 1,
        "Kanban.swift": 9,
        "KhaytApp.swift": 4,
        "Kiosk.swift": 2,
        "LicenceProofSheet.swift": 5,
        "LicenceWarning.swift": 5,
        "MachineHeads.swift": 4,
        "MachineLifeViews.swift": 4,
        "MachineSheet.swift": 31,
        "MachineStateChip.swift": 1,
        "MenuBar.swift": 1,
        "MenuBarPanel.swift": 19,
        "MilestonesSheet.swift": 9,
        "NewJobSheet.swift": 30,
        "NextUp.swift": 6,
        "OnOrder.swift": 8,
        "OperatorLockViews.swift": 26,
        "Operators.swift": 30,
        "OrcaFilaments.swift": 5,
        "OrderDetailsSheet.swift": 9,
        "OrderFlowViews.swift": 12,
        "OrdersTable.swift": 6,
        "PaperSheet.swift": 5,
        "PartTrackingSheets.swift": 10,
        "PauseSheet.swift": 3,
        "PaymentPlanSheet.swift": 16,
        "PaymentSheet.swift": 19,
        "PhonePairingViews.swift": 21,
        "PriceRow.swift": 4,
        "PrintedOutsideSheet.swift": 11,
        "PrintedPageSheet.swift": 1,
        "PurchaseLogSheet.swift": 9,
        "QcFailSheet.swift": 4,
        "QcInspector.swift": 1,
        "QuoteActions.swift": 5,
        "Quoting.swift": 8,
        "RatingSheet.swift": 8,
        "RecalculateSheet.swift": 6,
        "ReceiptQr.swift": 11,
        "ReceiveSheet.swift": 7,
        "RefundAfterVoidSheet.swift": 3,
        "RestoreSheet.swift": 4,
        "ReversalSheets.swift": 21,
        "SaveProblem.swift": 1,
        "ScanSheet.swift": 3,
        "ScheduleSheet.swift": 9,
        "SendChecks.swift": 3,
        "SendToPrinterSheet.swift": 5,
        "ServiceLog.swift": 18,
        "ShelfLabels.swift": 1,
        "ShipSheet.swift": 3,
        "Shop+LinkedSort.swift": 14,
        "Shop+PairedPhones.swift": 6,
        "Shop+PinPhones.swift": 6,
        "ShopSetupSheet.swift": 7,
        "ShoppingListSheet.swift": 1,
        "SiteFilter.swift": 1,
        "SlicerInboxSheet.swift": 17,
        "SnapshotHelp.swift": 1,
        "SnapshotMenuBar.swift": 1,
        "SnapshotPhonePairing.swift": 2,
        "SpendSheets.swift": 7,
        "Spending.swift": 9,
        "SpoolHistorySheet.swift": 6,
        "SpoolRepairSheet.swift": 3,
        "SpoolSheet.swift": 4,
        "SpoolStockSheets.swift": 14,
        "SpoolmanSheet.swift": 2,
        "StatementPeriodForm.swift": 5,
        "SupplierPrices.swift": 1,
        "SupplierSheet.swift": 8,
        "Surface.swift": 2,
        "TelemetryCard.swift": 11,
        "TemplateSheet.swift": 7,
        "TestPrintLogSheet.swift": 5,
        "Timelapse.swift": 4,
        "Updates.swift": 2
    ]
}
