import Foundation

/// Settings › Khayt Cloud › "Use this Mac for cameras" (Figma 386:151).
enum CameraUploadWords {
    static let table: [String: [String: String]] = [
        "mac.cam_up_title": ["en": "Cameras away from the shop", "ar": "الكاميرات من خارج الورشة"],
        "mac.cam_up_switch": ["en": "Use this Mac for cameras", "ar": "استخدم هذا الماك للكاميرات"],
        "mac.cam_up_this": [
            "en": "Phones away from the shop’s Wi‑Fi see the printers’ cameras through this Mac, only while someone is watching. Each picture is sealed with the shop’s key, so Khayt Cloud cannot see it.",
            "ar": "ترى الجوالات خارج شبكة الورشة كاميرات الطابعات عبر هذا الماك، فقط أثناء المشاهدة. كل صورة مختومة بمفتاح الورشة، فلا تراها سحابة خيط."],
        "mac.cam_up_nobody_auto": [
            "en": "No computer sends the cameras yet. This Mac will, the first time a phone away from the shop watches one.",
            "ar": "لا يرسل أي حاسوب الكاميرات بعد. سيرسلها هذا الماك أول مرة يشاهد فيها جوال من خارج الورشة كاميرا."],
        "mac.cam_up_nobody": [
            "en": "No computer sends the cameras, so phones away from the shop see none. Turn this on to send them from this Mac.",
            "ar": "لا يرسل أي حاسوب الكاميرات، فلا ترى الجوالات خارج الورشة شيئًا. شغّل هذا لإرسالها من هذا الماك."],
        "mac.cam_up_another": [
            "en": "Another computer sends the cameras now (since {since}). Turn this on to send them from this Mac instead.",
            "ar": "يرسل حاسوب آخر الكاميرات الآن (منذ {since}). شغّل هذا لإرسالها من هذا الماك بدلًا منه."],
        "mac.cam_up_member_off": [
            "en": "Only the shop’s owner chooses which computer sends the cameras. Ask the owner to allow this Mac.",
            "ar": "مالك الورشة وحده يختار الحاسوب الذي يرسل الكاميرات. اطلب من المالك السماح لهذا الماك."],
        "mac.cam_up_member_on": [
            "en": "The owner chose this Mac to send the cameras to phones away from the shop.",
            "ar": "اختار المالك هذا الماك لإرسال الكاميرات إلى الجوالات خارج الورشة."],
        "mac.cam_up_sending": ["en": "Sending now: {machines}.", "ar": "يُرسَل الآن: {machines}."],
        "mac.cam_up_owner_only": [
            "en": "Only the shop’s owner can change this. Sign in with the owner’s account to change it.",
            "ar": "مالك الورشة وحده يستطيع تغيير هذا. سجّل الدخول بحساب المالك لتغييره."],
        "mac.cam_up_taken": [
            "en": "Another computer now sends the cameras. This Mac has stopped.",
            "ar": "صار حاسوب آخر يرسل الكاميرات. توقف هذا الماك."],
        "mac.cam_up_sign_in": [
            "en": "Your Khayt Cloud sign-in has ended. Sign in again to change this.",
            "ar": "انتهى تسجيل دخولك إلى سحابة خيط. سجّل الدخول مجددًا لتغيير هذا."],
        "mac.cam_up_offline": [
            "en": "Khayt Cloud could not be reached. Nothing changed.",
            "ar": "تعذّر الوصول إلى سحابة خيط. لم يتغير شيء."],
        "mac.cam_up_failed": [
            "en": "Khayt Cloud did not take that change. Nothing changed; try again.",
            "ar": "لم تقبل سحابة خيط هذا التغيير. لم يتغير شيء؛ حاول مجددًا."],
    ]
}
