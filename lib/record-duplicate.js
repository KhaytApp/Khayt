'use strict';

/**
 * What a COPY of a job or a product carries, and what it leaves behind.
 *
 * ⌘D on a Mac makes another one of the thing in front of you. For a job that
 * means "the same work again for the same customer" — the parts, who it is
 * for, what was written about it — and NOT the history of the first one: its
 * payments, its invoice number, its dates, the runs it went through on a
 * printer, what it actually weighed. A copy that kept any of those would be a
 * second record of money or work that happened once.
 *
 * ── A JOB IS NOT COPIED, IT IS TAKEN AGAIN ────────────────────────────────
 *
 * `job()` does not return a record. It returns the INPUT `lib/order-new.js`
 * `newOrder` takes, so the copy is created by exactly the rule that creates
 * every other job: a fresh id from the shop's counter, an invoice number only
 * if it is a job rather than a quote, status `pending` or `quote`, no
 * payment, no dates beyond today's. Building the record here instead would be
 * a second answer to "what is a new job", free to drift from the first. The
 * host shows it in its new-job form first, so nothing is written — and no
 * invoice number is consumed — until the shop presses Save.
 *
 * A product has no counter, so `product()` returns the record itself with the
 * id the host minted (`uid('PROD')` is not pure) — minus what belongs to the
 * original alone: its pictures and papers (files on disk the original's record
 * names; a copy pointing at the same files would take them with it when either
 * is deleted), its SKU, its sync stamps and its listing state.
 *
 * Pure: no clock, no randomness, no I/O. Inputs are never mutated.
 */
(function (global) {

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const arrayOf = (v) => (Array.isArray(v) ? v : []);
  const str = (v) => (typeof v === 'string' ? v : '');
  /** JSON-shaped values only — which is all a book holds. */
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  /**
   * A part's own history — written while the job ran, true of that run only.
   * `id` too: two jobs must not share a part id.
   */
  const PART_RUN_KEYS = [
    'id', 'partStatus', 'partMachineId', 'startedAt', 'completedAt', 'printedAt',
    'actualWeight', 'actualPrintTime', 'actualGrams', 'failedAt', 'qcStatus',
    // Handed to the customer (partial delivery): order-edit locks a delivered
    // part, so a copy carrying it could not be edited (Fable on #3373, M2).
    'delivered', 'deliveredAt',
  ];

  /** The fields a job copy takes from its original, as `newOrder` reads them. */
  const JOB_CARRIED = ['project', 'clientId', 'clientRef', 'currency', 'productId'];
  /** What was written about the job. Carried: it is part of the work, not of its history. */
  const JOB_NOTES = ['notes', 'internalNotes', 'invoiceNotes'];

  // What Khayt wrote in `internalNotes` about THIS order's payment at the store, one sentence a line, in any
  // of the nine languages (the Mac's two, the desktop's five; {products} is names). A copy was not paid
  // there. test/store-payment.test.js holds the desktop's to the language files.
  const STORE_NOTES = [
    // mac.online_no_price
    "No price is known for {products}. Type the job’s price.",
    "لا يوجد سعر معروف لـ {products}. اكتب سعر الطلب.",
    "Für {products} ist kein Preis bekannt. Geben Sie den Preis des Auftrags ein.",
    "No se conoce ningún precio para {products}. Escriba el precio del trabajo.",
    "Aucun prix n’est connu pour {products}. Saisissez le prix de la commande.",
    "{products} の価格がわかりません。ジョブの価格を入力してください。",
    "Não há preço conhecido para {products}. Digite o preço do trabalho.",
    "{products} için bilinen bir fiyat yok. İşin fiyatını yazın.",
    "{products} 没有已知价格。请输入该任务的价格。",
    // mac.online_paid_unknown
    "The store says this order was paid, but not how much. Record the payment once the price is set.",
    "يقول المتجر إن هذا الطلب مدفوع، لكنه لم يذكر المبلغ. سجّل الدفعة بعد تحديد السعر.",
    "Laut Shop ist diese Bestellung bezahlt, aber der Betrag fehlt. Erfassen Sie die Zahlung, sobald der Preis festgelegt ist.",
    "La tienda indica que este pedido está pagado, pero no cuánto. Registre el pago cuando el precio esté definido.",
    "La boutique indique que cette commande est payée, mais pas le montant. Enregistrez le paiement une fois le prix défini.",
    "ストアではこの注文は支払い済みですが、金額が示されていません。価格を設定したら支払いを記録してください。",
    "A loja informa que este pedido foi pago, mas não o valor. Registre o pagamento depois de definir o preço.",
    "Mağaza bu siparişin ödendiğini bildiriyor ama tutarı belirtmiyor. Fiyat belirlenince ödemeyi kaydedin.",
    "商店显示此订单已付款，但未说明金额。设定价格后，请记录付款。",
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
  ];
  // And about THIS print: slice.by_hand_note, the filament settings a person chose for it.
  const PRINT_NOTES = [
    "Filament settings: {preset}, chosen by hand.",
    "إعدادات الخيط: {preset}، اختيرت يدويًا.",
    "Filament-Einstellungen: {preset}, von Hand gewählt.",
    "Ajustes de filamento: {preset}, elegidos a mano.",
    "Réglages de filament : {preset}, choisis à la main.",
    "フィラメント設定：{preset}（手動で選択）。",
    "Configurações de filamento: {preset}, escolhidas à mão.",
    "Filament ayarları: {preset}, elle seçildi.",
    "耗材设置：{preset}，手动选择。",
  ];
  const STORE_NOTE = new RegExp('^\\s*(?:' + STORE_NOTES.concat(PRINT_NOTES).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\{(products|preset)\\\}/, '.+')).join('|') + ')\\s*$');
  /** The notes without those sentences; every other line, blank ones too, as it was. */
  function withoutStoreNotes(notes) {
    const lines = str(notes).split('\n');
    const kept = lines.filter((l) => !STORE_NOTE.test(l));
    return kept.length === lines.length ? str(notes) : kept.join('\n');
  }

  /** One part, without the run it went through. */
  function freshPart(p) {
    const out = {};
    for (const k of Object.keys(p)) {
      if (PART_RUN_KEYS.includes(k)) continue;
      out[k] = clone(p[k]);
    }
    return out;
  }

  /**
   * The new-job input for another of `order`.
   *
   * A quote copies as a quote (`asQuote`) — a quote still waiting for its
   * answer is the one case where the copy is most likely a second option to
   * send the same customer. Anything else copies as a new job.
   */
  function job(order) {
    const o = isObj(order) ? order : {};
    const input = {};
    for (const k of JOB_CARRIED) {
      if (o[k] !== undefined && o[k] !== null && o[k] !== '') input[k] = clone(o[k]);
    }
    for (const k of JOB_NOTES) input[k] = str(o[k]);
    input.internalNotes = withoutStoreNotes(input.internalNotes);
    input.project = str(o.project);
    input.parts = arrayOf(o.parts).filter(isObj).map(freshPart);
    const components = arrayOf(o.components).filter((c) => isObj(c) && c.consumableId);
    if (components.length) input.components = clone(components);
    if (+o.assemblyQty > 0) input.assemblyQty = +o.assemblyQty;
    input.discountPct = Math.min(100, Math.max(0, +o.discountPct || 0));
    input.shippingCost = Math.max(0, +o.shippingCost || 0);
    // A percentage line keeps only its percentage: the amount it resolved to
    // was the ORIGINAL's price, and the copy is priced again.
    const extras = arrayOf(o.extraLines).filter(isObj).map((l) => {
      const c = clone(l);
      if (c.pct !== undefined && c.pct !== null) delete c.amount;
      return c;
    });
    if (extras.length) input.extraLines = extras;
    // A quote still waiting for its answer — on hold too, as lib/device-roles.js
    // awaitingQuote reads it, so the copy is what the gate asked a quote's
    // scope for (Fable on #3373: an on-hold quote copied as a numbered job).
    input.asQuote = o.status === 'quote'
      || (o.status === 'on_hold' && !!o.hasQuote && !o.quoteAcceptedAt && !o.clientApprovedAt);
    return input;
  }

  /**
   * Siblings, reached at CALL time: in the Mac's one JavaScriptCore context
   * they are globals (`order-new` and `calculator-cost` load before this file).
   */
  function sibling(name, file) {
    if (global[name]) return global[name];
    if (typeof require !== 'function') return null;
    try { return require(file); } catch (_) { return null; }
  }
  const num = (v, d) => { const n = +v; return Number.isFinite(n) ? n : d; };

  /**
   * The order's customer, when the book still has them; null when it does
   * not. A copy pointing at a deleted customer "looks linked and is not"
   * (the Mac sheet's words): it is a walk-in instead. `clients` absent: kept,
   * there is nothing to judge against.
   */
  function liveClientId(order, clients) {
    const id = isObj(order) ? order.clientId : null;
    if (id === undefined || id === null || id === '') return null;
    if (!Array.isArray(clients)) return id;
    return clients.some((c) => isObj(c) && c.id === id) ? id : null;
  }

  /**
   * The COMPLETE `newOrder` input for another of `order` — what the desk's
   * Duplicate, the Mac's ⌘D and a phone's "Duplicate job" all save. One rule,
   * so a copy costs the same whichever computer (or phone) made it.
   *
   * `ctx`: `{ settings, inventory, consumables, clients }` — the book.
   *
   *  1. Back into the shop's currency (`inShopCurrency`, today's rate): the
   *     shipping, extra lines and parts it returns replace the original's.
   *  2. What is carried and what is reset: `job()`.
   *  3. Parts costed again as LINE totals (`partTotalCost`, unit × qty), each
   *     by its own mark: a product's part (`orderLevelCosts`) without the
   *     labour and packaging the order holds once, a hand part with its own.
   *     Rates the part does not say are filled first (print-rates forCopy) and
   *     stay on the copy.
   *     A once-job (the original has `labourCost` or `packagingCost`) carries
   *     those two from the ORIGINAL row, unconverted — the shop's currency —
   *     and tags its marked parts `onceGroup: 'JOB'`, the cart's bookkeeping
   *     (build.js syncFixedCosts); a host strips it before `newOrder`, as the
   *     desk's Save does.
   *  4. The shop's default margin, not the original's.
   *  5. Never: a typed or rounded price, rush, a deposit, a priority, "from
   *     stock". A copy is priced by the shop's rules.
   *  6. A customer the book no longer has is dropped: a walk-in.
   *  7. `ctx.overheadPerHour`, the shop's figure today, is charged as a new
   *     job is; none handed in, none charged.
   *
   * No due date and no machine: a host adds them when asked for them.
   */
  function jobInput(order, ctx) {
    const o = isObj(order) ? order : {};
    const c = isObj(ctx) ? ctx : {};
    const settings = isObj(c.settings) ? c.settings : {};
    const N = sibling('KhaytOrderNew', './order-new.js');
    const CC = sibling('KhaytCalculatorCost', './calculator-cost.js');
    const PR = sibling('KhaytPrintRates', './print-rates.js');
    if (!N || typeof N.inShopCurrency !== 'function' || !CC || typeof CC.partTotalCost !== 'function' || !PR) {
      throw new Error('KhaytRecordDuplicate.jobInput needs KhaytOrderNew, KhaytCalculatorCost and KhaytPrintRates');
    }
    // A damaged entry in `parts` (null, text) is no part: it was copied as one, costed at labour alone.
    const shop = N.inShopCurrency(Object.assign({}, o, { parts: arrayOf(o.parts).filter(isObj) }), settings);
    const source = Object.assign({}, o, {
      shippingCost: shop.shippingCost, extraLines: arrayOf(shop.extraLines), parts: arrayOf(shop.parts),
    });
    const input = job(source);
    if (shop.noRate) input.noRate = shop.noRate;   // never on the new job: `refusal` reads it
    const costCtx = { inventory: arrayOf(c.inventory), settings, consumables: arrayOf(c.consumables) };
    // The ORIGINAL row's once-costs, unconverted: the shop's currency.
    const labour = Math.max(0, num(o.labourCost, 0));
    const packaging = Math.max(0, num(o.packagingCost, 0));
    const once = labour > 0 || packaging > 0;
    // Each part by its own mark (calculator-cost partOpts): a product's part
    // carries `orderLevelCosts` and is costed without the labour and packaging
    // the ORDER holds; a hand part beside it keeps its own labour (#2599, the
    // reprint's money review M1: an order-wide option dropped ~164).
    // A once-job whose parts carry no mark at all (a record from before the
    // mark) is read as the desk always read it: every part holds its share
    // without labour and packaging, and is marked — or the order's two costs
    // would be dropped by the cart and the copy priced ~100 short (#2577).
    const unmarked = once && !input.parts.some((p) => p.orderLevelCosts === true);
    input.parts = input.parts.map((p) => {
      const copy = PR.forCopy(p, { settings, preset: c.rates, inventory: costCtx.inventory });
      if (unmarked) copy.orderLevelCosts = true;
      copy.baseCost = CC.partTotalCost(copy, costCtx);
      if (once && copy.orderLevelCosts === true) copy.onceGroup = 'JOB';
      return copy;
    });
    if (once) Object.assign(input, { labourCost: labour, packagingCost: packaging });
    const m = settings.defaultMargin;
    input.margin = typeof m === 'number' && Number.isFinite(m) && m >= 0 ? m : 30;
    input.rushEnabled = false;
    input.depositAmount = 0;
    // The shop's overhead per print hour, worked out by the host from the book
    // (lib/public-quote.js overheadPerHourFor) — both desks charge it on a new
    // job, so a copy does too. newOrder decides which hours it falls on.
    const oh = +c.overheadPerHour;
    if (c.overheadPerHour != null && Number.isFinite(oh) && oh > 0) input.overheadPerHour = oh;
    else delete input.overheadPerHour;
    const clientId = liveClientId(o, c.clients);
    if (clientId === null) delete input.clientId; else input.clientId = clientId;
    return input;
  }

  /**
   * May `order` be copied at a price? null, or the refusal of
   * lib/part-from-print-file.js copyRefusal: `{ reason, parts? }`. `input` is what
   * `jobInput` made of the same order. A copy is priced again, so one whose
   * parts say nothing would be a new job for 0, or for labour alone. And
   * `{ reason: 'no_rate', currency }` when it carries shipping, a fixed line or
   * an agreed price in a currency nobody has a rate for (inShopCurrency noRate).
   */
  function refusal(order, input) {
    if (input && input.noRate) return { reason: 'no_rate', currency: input.noRate };
    const F = sibling('KhaytPartFromPrintFile', './part-from-print-file.js');
    if (!F) throw new Error('KhaytRecordDuplicate.refusal needs KhaytPartFromPrintFile');
    return F.copyRefusal(order, input && input.parts);
  }

  /** `input.parts` with those the refusal names marked, for a screen that asks for their figures (copyMarked). */
  const markUncosted = (order, input) => sibling('KhaytPartFromPrintFile', './part-from-print-file.js').copyMarked(order, input && input.parts);

  /** A product's own files and stamps — see the header. */
  const PRODUCT_DROPPED = [
    'id', 'rev', 'updatedAt', 'createdAt', 'images', 'imagePath', 'thumbnail',
    'docs', 'sku', 'storefrontHidden',
  ];

  /**
   * Another of `product`, under `ctx.id`, created `ctx.today`.
   *
   * `ctx.suffix` is the host's word for "copy", in the shop's language; it is
   * appended to every name the product has, so the copy is never mistaken for
   * the original in a list.
   */
  function product(original, ctx) {
    const p = isObj(original) ? original : {};
    const c = isObj(ctx) ? ctx : {};
    if (!str(c.id)) throw new Error('KhaytRecordDuplicate.product needs an id');
    const out = {};
    for (const k of Object.keys(p)) {
      if (PRODUCT_DROPPED.includes(k)) continue;
      out[k] = clone(p[k]);
    }
    out.id = c.id;
    if (str(c.today)) out.createdAt = c.today;
    const suffix = str(c.suffix).trim();
    if (suffix) {
      for (const k of Object.keys(out)) {
        // `name`, `nameEn`, `nameAr`, `name_fr`… — every language's name.
        if (!/^name([A-Z_].*)?$/.test(k)) continue;
        const v = str(out[k]).trim();
        if (v) out[k] = `${v} ${suffix}`;
      }
    }
    return out;
  }

  const api = { PART_RUN_KEYS, PRODUCT_DROPPED, PRINT_NOTES, STORE_NOTES, withoutStoreNotes, job, jobInput, refusal, markUncosted, liveClientId, product };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytRecordDuplicate = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
