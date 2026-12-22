import Foundation

/// The printers `PrinterIdentity` knows: `lib/send-checks.js` UNNAMED, NOISE, VENDORS,
/// ALIASES, MODELS, BARE, HARMLESS, VARIANT and SPELT, as they are there. Change that file first;
/// `SendRuleVectorTests` compares the two.
extension PrinterIdentity {
    /// A preset that names no printer ("Generic Klipper Printer", "MyKlipper").
    static let unnamed: Set<String> = [
        "generic", "custom", "myklipper", "mymarlin", "myrrf", "mytoolchanger", "fdm", "resin",
    ]

    /// Words that do not make it another printer.
    static let noise: Set<String> = [
        "lab", "original", "3d", "printer", "combo", "ams", "cfs", "canvas", "hf", "input", "shaper",
    ]

    /// A maker, as it may be written.
    static let vendors: [String: String] = [
        "bambulab": "bambu", "bbl": "bambu", "sm": "snapmaker", "ankermake": "anker", "bambu": "bambu",
        "prusa": "prusa", "creality": "creality", "anycubic": "anycubic", "elegoo": "elegoo", "sovol": "sovol",
        "snapmaker": "snapmaker", "qidi": "qidi", "voron": "voron", "flsun": "flsun", "ultimaker": "ultimaker",
        "raise3d": "raise3d", "anker": "anker", "artillery": "artillery", "tronxy": "tronxy",
        "flashforge": "flashforge", "biqu": "biqu", "kingroon": "kingroon", "infimech": "infimech",
        "ratrig": "ratrig", "vivedino": "vivedino", "twotrees": "twotrees", "geeetech": "geeetech",
        "sunlu": "sunlu", "wanhao": "wanhao", "lulzbot": "lulzbot",
    ]

    /// Other names of one model: short forms, renamed printers, and the ids Bambu writes in a sliced project.
    static let aliases: [String: String] = [
        "x1c": "x1carbon", "plus4": "xplus4", "ad5m": "adventurer5m", "ad5mpro": "adventurer5mpro",
        "cc": "centauricarbon", "photonm5s": "photonmonom5s", "photonm3": "photonmonom3", "blp001": "x1carbon",
        "blp002": "x1", "c11": "p1p", "c12": "p1s", "c13": "x1e", "n1": "a1mini", "n2s": "a1", "n7": "p2s",
        "n6": "x2d", "n9": "a2l", "o1d": "h2d", "o1e": "h2dpro", "o1s": "h2s", "o1c2": "h2c",
    ]

    /// The models known, by maker. One missing here is never called another printer.
    static let models: [String: Set<String>] = [
        "bambu": [
            "x1", "x1carbon", "x1e", "x2d", "p1s", "p1p", "p2s", "p3c", "a1", "a1mini", "a2l", "h2d", "h2dpro",
            "h2s", "h2c", "h3c",
        ],
        "prusa": [
            "mk2", "mk2s", "mk25", "mk25s", "mk3", "mk3s", "mk35", "mk35s", "mk39", "mk39s", "mk4", "mk4s", "mini",
            "xl", "coreone", "coreonel", "coreoneindx", "sl1", "sl1s",
        ],
        "creality": [
            "k1", "k1max", "k1c", "k1se", "k2", "k2pro", "k2plus", "hi", "ender3", "ender3pro", "ender3max",
            "ender3neo", "ender3v2", "ender3v2neo", "ender3s1", "ender3s1pro", "ender3s1plus", "ender3v3",
            "ender3v3se", "ender3v3ke", "ender3v3plus", "ender5", "ender5s", "ender5pro", "ender5plus",
            "ender5max", "ender5s1", "ender6", "cr10", "cr10s", "cr10max", "cr10se", "cr10smart", "cr10v2",
            "cr10v3", "cr6se", "cr6max", "crm4", "sermoonv1",
        ],
        "anycubic": [
            "kobra", "kobraneo", "kobramax", "kobraplus", "kobra2", "kobra2neo", "kobra2pro", "kobra2plus",
            "kobra2max", "kobra3", "kobra3v2", "kobra3max", "kobras1", "kobras1max", "kobrax", "4maxpro",
            "4maxpro2", "chiron", "vyper", "i3megas", "photonmonom3", "photonmonom5s",
        ],
        "elegoo": [
            "neptune", "neptune2", "neptune2d", "neptune2s", "neptune3", "neptune3pro", "neptune3plus",
            "neptune3max", "neptune4", "neptune4pro", "neptune4plus", "neptune4max", "neptunex", "centauri",
            "centauricarbon", "centauricarbon2", "orangestormgiga", "saturn4ultra", "mars5ultra",
        ],
        "sovol": [
            "sv01", "sv01pro", "sv02", "sv05", "sv06", "sv06plus", "sv06ace", "sv06plusace", "sv07", "sv07plus",
            "sv08", "sv08max", "zero",
        ],
        "snapmaker": [
            "u1", "j1", "j1s", "artisan", "a150", "a250", "a350", "a250t", "a350t", "20a150", "20a250", "20a350",
        ],
        "qidi": [
            "q1pro", "q2", "q2c", "xcfpro", "xmax", "xmax3", "xmax4", "xplus", "xplus3", "xplus4", "xsmart3",
        ],
        "voron": [
            "01", "02", "18", "24", "trident", "switchwire",
        ],
        "flsun": [
            "q5", "qqspro", "s1", "superracer", "t1", "t1pro", "v400",
        ],
        "ultimaker": [
            "2", "s3", "s5", "s7",
        ],
        "raise3d": [
            "pro2", "pro2plus", "pro3", "pro3plus",
        ],
        "anker": [
            "m5", "m5c",
        ],
        "artillery": [
            "genius", "geniuspro", "hornet", "m1pro", "sidewinderx1", "sidewinderx2", "sidewinderx3pro",
            "sidewinderx3plus", "sidewinderx4pro", "sidewinderx4plus",
        ],
        "tronxy": [
            "x1", "x5sa", "x5sa400",
        ],
        "flashforge": [
            "ad5x", "adventurer3", "adventurer4", "adventurer5m", "adventurer5mpro", "guider2s", "guider3ultra",
            "guider4", "guider4pro",
        ],
        "biqu": [
            "b1", "bx", "hurakan",
        ],
        "kingroon": [
            "klp1", "kp3s", "kp3s30", "kp3sv1", "kp3spros1", "kp3sprov2",
        ],
        "geeetech": [
            "a10m", "a10pro", "a10t", "a20", "a20m", "a20t", "a30m", "a30pro", "a30t", "m1", "mizar", "mizarm",
            "mizarmax", "mizarpro", "mizars", "thunder",
        ],
    ]

    /// Models said without their maker ("U1", "A1 mini"), and whose they are. Not a bare "Mini": two makers have it.
    static let bare: [String: String] = [
        "x1": "bambu", "x1carbon": "bambu", "x1e": "bambu", "x2d": "bambu", "p1s": "bambu", "p1p": "bambu",
        "p2s": "bambu", "a1": "bambu", "a1mini": "bambu", "a2l": "bambu", "h2d": "bambu", "h2dpro": "bambu",
        "h2s": "bambu", "h2c": "bambu", "u1": "snapmaker", "j1": "snapmaker", "artisan": "snapmaker",
        "k1": "creality", "k1max": "creality", "k1c": "creality", "k1se": "creality", "k2plus": "creality",
        "ender3": "creality", "ender3pro": "creality", "ender3v2": "creality", "ender3s1": "creality",
        "ender3s1pro": "creality", "ender3v3": "creality", "ender3v3se": "creality", "ender3v3ke": "creality",
        "ender3v3plus": "creality", "sv06": "sovol", "sv06plus": "sovol", "sv06ace": "sovol", "sv07": "sovol",
        "sv08": "sovol", "xplus4": "qidi", "xmax3": "qidi", "xplus3": "qidi", "kobra2": "anycubic",
        "kobra3": "anycubic", "kobras1": "anycubic", "neptune4": "elegoo", "neptune4pro": "elegoo",
        "centauricarbon": "elegoo", "adventurer5m": "flashforge", "adventurer5mpro": "flashforge",
    ]

    /// All that may be left over beside a known model, with a nozzle size and a "#2".
    static let harmless: Set<String> = [
        "left", "right", "black", "white", "grey", "gray", "silver", "gold", "red", "blue", "green", "yellow",
        "orange", "purple", "pink", "brown",
    ]

    /// Words that make it another printer, or another firmware, even in the shop's own label.
    static let variant: Set<String> = [
        "mini", "max", "pro", "plus", "ultra", "neo", "nano", "lite", "duo", "se", "ke", "ace", "dual", "idex",
        "hybrid", "carbon", "xl", "hs", "indx", "cf", "evo", "turbo", "giga", "smart", "air", "belt", "bkit",
        "qskit", "ii", "iii", "iv", "klipper", "marlin", "rrf",
    ]

    /// Whole words in the shop's own letters: "A1 ميني" is an A1 mini.
    static let spelt: [String: String] = [
        "ميني": "mini", "مينى": "mini", "ミニ": "mini", "迷你": "mini", "мини": "mini", "برو": "pro", "プロ": "pro",
        "про": "pro", "ماكس": "max", "макс": "max", "بلس": "plus", "بلص": "plus", "плюс": "plus", "الترا": "ultra",
        "ألترا": "ultra", "كاربون": "carbon", "نانو": "nano", "بامبو": "bambu", "لاب": "lab", "بروسا": "prusa",
        "كرياليتي": "creality", "سنابميكر": "snapmaker", "يسار": "left", "اليسار": "left", "يسرى": "left",
        "اليسرى": "left", "يمين": "right", "اليمين": "right", "يمنى": "right", "اليمنى": "right", "أسود": "black",
        "الأسود": "black", "سوداء": "black", "السوداء": "black", "أبيض": "white", "الأبيض": "white",
        "بيضاء": "white", "البيضاء": "white", "أحمر": "red", "الأحمر": "red", "حمراء": "red", "الحمراء": "red",
        "أزرق": "blue", "الأزرق": "blue", "زرقاء": "blue", "الزرقاء": "blue", "أخضر": "green", "الأخضر": "green",
        "خضراء": "green", "الخضراء": "green", "رمادي": "grey", "الرمادي": "grey", "رمادية": "grey",
        "الرمادية": "grey",
    ]
}
