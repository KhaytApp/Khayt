import Foundation

/// The sync audit's guards are kept across launches in UserDefaults (a phone
/// just paired sends nothing before a pull; another shop's edits wait). A
/// test that pairs leaves them set for every later test class in the run;
/// those that pair or sync reset them here.
enum SyncGuardDefaults {
    static let keys = ["khayt.pullBeforeSend", "khayt.bookMacIdentity", "khayt.otherShopEdits",
                       "khayt.otherShopMayConfirm", "khayt.otherShopName", "khayt.sameShopConfirmed"]
    static func reset() { for key in keys { UserDefaults.standard.removeObject(forKey: key) } }
}
