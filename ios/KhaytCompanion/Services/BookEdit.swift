import Foundation

/// What a write to this phone's book IS, said by the code that writes it.
///
/// ── ONE DOOR FOR EVERY EDIT (B2, part a) ──────────────────────────────────
///
/// Every write that changes the book's records goes through `CompanionBook`'s
/// edit calls (`edit`, `updateRecord`, `appendRecord(s)`, `insertRecord`), and
/// each takes one of these. Nothing reads it yet: this part changes no
/// behaviour. Part b keeps a journal of the person's edits from it, so the
/// Sync sheet can list what is waiting to send, one edit at a time, and offer
/// Undo where the edit's own rules allow (~/Khayt-proposals/
/// ios-b2-undo-waiting-edit.md).
///
/// `BookEditDoorTests` reads the source and fails if a file writes the book
/// another way, so a new edit cannot skip the journal by being written before
/// it existed.
///
/// The sync paths are NOT edits and take none: a fold, `markSynced`,
/// `takeUpstream`, a heal, the import hold, sign-out. They use `swap`,
/// `replace` and the baseline calls, which stay as they were. A person's edit
/// that must be a swap (a void put back, a carried credit note numbered: both
/// computed off the book, then written only over the copy they read) says so
/// with `swap(from:to:as:)`.
struct BookEdit: Equatable, Sendable {
    enum Kind: String, CaseIterable, Sendable {
        // A job's work.
        case moveJob, assignMachine, printingOn, editJob, milestones, connectorValues
        case reviseQuote, quoteFollowUp, quoteShared
        case ship, markShipped, markDelivered
        case newJob, takeWaiting, waitingStatus
        // Money: listed in part b, never undone on the phone (Dev Hub, Dec 15).
        // The fix for one is its proper reversal, as on the desktop and the Mac.
        case payment, aboveBill, refund, paymentPlan
        case voidInvoice, voidUndone, creditNote, creditNoteNumber, creditNoteSent, expense
        // Stock, shop and customers.
        case spoolRemaining, addSpools, deleteSpool, logWaste
        // Purchase orders (iPhone parity 5b): a draft, a hand close, and a
        // delivery booked in, which moves money (an expense) and so is listed
        // with the money edits.
        case draftOrder, closeOrder, receiveGoods
        // A failed inspection: the job's fields, a defect, a waste row, the
        // shelf, and the scrap, the reprint or the move back to Pending, in one
        // swap (`QcFailureBook.record`).
        case qcFailure
        case careDone, careDeferred, supplier, customerNote
        // Not a person's edit: a shop rule applying itself, or the sample shop's
        // screenshot setup. Written through the same door, never journalled.
        // `invoiceQr`: the tax QR an invoice was first drawn with, kept on its job.
        case settle, invoiceQr, sampleShop
        #if DEBUG
        case test
        #endif

        /// Money moved, or a document about money changed. No Undo for these.
        var isMoney: Bool {
            switch self {
            case .payment, .aboveBill, .refund, .paymentPlan,
                 .voidInvoice, .voidUndone, .creditNote, .creditNoteNumber, .creditNoteSent, .expense,
                 .receiveGoods: return true
            default: return false
            }
        }

        /// Made by the person holding the phone, so part b lists it.
        var isPersons: Bool {
            switch self {
            case .settle, .invoiceQr, .sampleShop: return false
            #if DEBUG
            case .test: return false
            #endif
            default: return true
            }
        }
    }

    let kind: Kind
    /// The record the edit is about (a job's id, a spool's id), for the words
    /// part b shows. Nil where the edit names none.
    let subject: String?

    init(_ kind: Kind, _ subject: String? = nil) {
        self.kind = kind
        self.subject = subject
    }

    #if DEBUG
    /// Tests that set a book up.
    static let test = BookEdit(.test)
    #endif
}
