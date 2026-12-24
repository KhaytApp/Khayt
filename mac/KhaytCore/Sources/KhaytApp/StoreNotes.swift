import Foundation
import KhaytCore

/// The desktop's sentences about an order's payment at its store (`store.partly_paid`, `store.refunded`,
/// `store.cancelled`, `store.unpaid`, `store.unknown`), in the nine languages: a line Khayt wrote in the
/// job's internal notes, about THAT order. A copy or a reprint was not paid there, so it leaves them behind
/// (`lib/record-duplicate.js` STORE_NOTES, which a test holds this list to).
enum StoreNotes {
    /// Which sentence an order from a store carries, as a key; nil when its payment needs no look.
    static func key(for payload: JSONValue) -> String? {
        guard !StoreOrderPayment.platform(payload).isEmpty else { return nil }
        if StoreOrderPayment.storeState(payload) == "unknown" { return "store.unknown" }
        switch StoreOrderPayment.paidState(payload) {
        case "partly_paid": return "store.partly_paid"
        case "refunded": return "store.refunded"
        case "cancelled": return "store.cancelled"
        case "unpaid": return "store.unpaid"
        default: return nil
        }
    }

    static let sentences: Set<String> = [
        // store.partly_paid
        "Partly paid at the store. Check there how much was paid, and record it here yourself.",
        "مدفوع جزئيًا في المتجر. تحقّق هناك من المبلغ المدفوع وسجّله هنا بنفسك.",
        "Im Shop teilweise bezahlt. Prüfen Sie dort, wie viel bezahlt wurde, und erfassen Sie es hier selbst.",
        "Pagado en parte en la tienda. Comprueba allí cuánto se pagó y regístralo aquí a mano.",
        "Payée en partie sur la boutique. Vérifiez-y le montant payé et enregistrez-le ici vous-même.",
        "ストアで一部支払い済みです。支払額をストアで確認し、ここにご自身で記録してください。",
        "Pago em parte na loja. Confira lá quanto foi pago e registre aqui manualmente.",
        "Mağazada kısmen ödendi. Ne kadar ödendiğini orada kontrol edip buraya kendiniz kaydedin.",
        "在商店已部分付款。请在商店核对已付金额，并自行在此记录。",
        // store.refunded
        "Refunded at the store, in full or in part. Check the order there before you start it.",
        "أُعيد المبلغ في المتجر كليًا أو جزئيًا. تحقّق من الطلب هناك قبل أن تبدأ به.",
        "Im Shop ganz oder teilweise erstattet. Prüfen Sie die Bestellung dort, bevor Sie damit beginnen.",
        "Reembolsado en la tienda, en todo o en parte. Revisa allí el pedido antes de empezarlo.",
        "Remboursée sur la boutique, en tout ou en partie. Vérifiez-y la commande avant de la commencer.",
        "ストアで全額または一部が返金されています。始める前に、ストアで注文を確認してください。",
        "Reembolsado na loja, no todo ou em parte. Confira o pedido lá antes de começar.",
        "Mağazada tamamen ya da kısmen iade edildi. Başlamadan önce siparişi orada kontrol edin.",
        "商店已全额或部分退款。开始制作前，请先在商店核对订单。",
        // store.cancelled
        "Cancelled at the store. Check the order there before you start it.",
        "أُلغي في المتجر. تحقّق من الطلب هناك قبل أن تبدأ به.",
        "Im Shop storniert. Prüfen Sie die Bestellung dort, bevor Sie damit beginnen.",
        "Cancelado en la tienda. Revisa allí el pedido antes de empezarlo.",
        "Annulée sur la boutique. Vérifiez-y la commande avant de la commencer.",
        "ストアでキャンセルされています。始める前に、ストアで注文を確認してください。",
        "Cancelado na loja. Confira o pedido lá antes de começar.",
        "Mağazada iptal edildi. Başlamadan önce siparişi orada kontrol edin.",
        "商店已取消此订单。开始制作前，请先在商店核对订单。",
        // store.unpaid
        "Not paid when the order came in. Check at the store before you ask the customer for the money.",
        "لم يكن الطلب مدفوعًا عند وصوله. تحقّق في المتجر قبل أن تطلب المبلغ من العميل.",
        "Beim Eingang der Bestellung noch nicht bezahlt. Prüfen Sie es im Shop, bevor Sie das Geld vom Kunden verlangen.",
        "Sin pagar cuando llegó el pedido. Compruébalo en la tienda antes de pedir el dinero al cliente.",
        "Non payée à l’arrivée de la commande. Vérifiez sur la boutique avant de demander l’argent au client.",
        "注文が届いた時点では未払いでした。お客様に支払いを求める前に、ストアで確認してください。",
        "Não estava pago quando o pedido chegou. Confira na loja antes de pedir o dinheiro ao cliente.",
        "Sipariş geldiğinde ödenmemişti. Müşteriden parayı istemeden önce mağazada kontrol edin.",
        "订单送达时尚未付款。向客户收款前，请先在商店核对。",
        // store.unknown
        "The store gave a payment status Khayt doesn’t know. Check the order there before you start it.",
        "أعطى المتجر حالة دفع لا يعرفها خيط. تحقّق من الطلب هناك قبل أن تبدأ.",
        "Der Shop meldet einen Zahlungsstatus, den Khayt nicht kennt. Prüfen Sie die Bestellung dort, bevor Sie anfangen.",
        "La tienda dio un estado de pago que Khayt no conoce. Comprueba el pedido allí antes de empezar.",
        "La boutique a donné un état de paiement que Khayt ne connaît pas. Vérifiez-y la commande avant de commencer.",
        "Khayt の知らない支払い状況がストアから届きました。作業を始める前に、ストアで注文を確認してください。",
        "A loja deu um status de pagamento que o Khayt não conhece. Confira o pedido lá antes de começar.",
        "Mağaza, Khayt’ın bilmediği bir ödeme durumu bildirdi. Başlamadan önce siparişi orada kontrol edin.",
        "商店提供了 Khayt 无法识别的付款状态。开始制作前，请先在商店核对订单。",
    ]
}
