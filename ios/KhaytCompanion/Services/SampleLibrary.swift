import Foundation

/// The sample shop's library, kept on the phone: there is no Mac to ask. The
/// same search and folder rules as `GET /api/library` (`docs/LAN_API.md`), so
/// the screen reads it exactly as it reads a real shop's.
enum SampleLibrary {
    static let items: [LibraryItem] = {
        let json = #"""
        [
          {"id":"PF-sample-lantern","addedAt":1790726400000,"name":"Lantern","folder":"Home/Lighting","category":"Decor","tags":["gift","multicolour"],"material":"PLA Silk","ext":"3mf","favorite":true,"timesPrinted":6,"lastPrinted":"2026-08-12","thumb":false,"estimable":true,"printTimeMins":318,"grams":154,"plates":[{"index":1,"name":"Body","printTimeMins":205,"grams":112},{"index":2,"name":"Cap","printTimeMins":113,"grams":42}],"testedNotes":"Silk PLA at 220. Glue stick on the cap plate.","colors":[{"hex":"#0F5257","grams":112},{"hex":"#D4AF37","grams":42}]},
          {"id":"PF-sample-vase","addedAt":1789430400000,"name":"Spiral vase","folder":"Home","category":"Decor","tags":["vase mode"],"material":"PLA","ext":"3mf","favorite":false,"timesPrinted":2,"lastPrinted":"2026-07-30","thumb":false,"estimable":true,"printTimeMins":214,"grams":52},
          {"id":"PF-sample-dallah","addedAt":1790208000000,"name":"Dallah coffee pot","folder":"Gifts","category":"Gifts","tags":["ramadan","gift"],"material":"PETG","ext":"3mf","favorite":true,"timesPrinted":4,"thumb":false,"estimable":true,"printTimeMins":412,"grams":146.3,"colors":[{"hex":"#C8AD7F"},{"hex":"#1A1A1A"}]},
          {"id":"PF-sample-king-1","addedAt":1789948800000,"name":"KING Abdulaziz — relief 200mm","folder":"Saudi Kings","category":"Wall art","tags":["relief","portrait"],"material":"PLA+ 2.0","ext":"3mf","favorite":true,"timesPrinted":7,"lastPrinted":"2026-08-12","thumb":false,"estimable":true,"testedNotes":"Bed at 65. The first layer on the beard lifts if the plate is not clean.","colors":[{"hex":"#1A1A1A"},{"hex":"#4A4A4A"},{"hex":"#9AA0A6"},{"hex":"#D0D3D6"},{"hex":"#FFFFFF"}],"swapsKnown":false},
          {"id":"PF-sample-falcon","addedAt":1787875200000,"name":"Falcon hood","folder":"Gifts","category":"Gifts","tags":["falconry"],"material":"TPU 95A","ext":"stl","favorite":false,"timesPrinted":12,"thumb":false,"estimable":true,"colors":[{"hex":"#8B5A2B"}]},
          {"id":"PF-sample-bracket","addedAt":1788652800000,"name":"Shelf bracket","folder":"Parts","category":"Functional","tags":["engineering"],"material":"PA-CF","ext":"stl","favorite":false,"timesPrinted":2,"thumb":false,"estimable":true,"colors":[{"hex":"#1A1A1A"}]},
          {"id":"PF-sample-gripper","addedAt":1787616000000,"name":"Soft gripper","folder":"Parts","category":"Functional","tags":["flexible"],"material":"TPU 95A","ext":"step","favorite":false,"timesPrinted":0,"thumb":false,"estimable":false},
          {"id":"PF-sample-drone-arm","addedAt":1789689600000,"name":"Drone arm v4","category":"Functional","tags":["drone"],"material":"PLA+","ext":"3mf","favorite":false,"timesPrinted":3,"thumb":false,"estimable":true,"printTimeMins":96,"grams":38,"colors":[{"hex":"#1C1C22","grams":30},{"hex":"#2F6FDE","grams":8}],"swapCount":14,"swapsKnown":true},
          {"id":"PF-sample-cable-clips","addedAt":1788134400000,"name":"Cable clip set","category":"Functional","tags":["desk"],"material":"PETG","ext":"3mf","favorite":false,"timesPrinted":9,"thumb":false,"estimable":true,"printTimeMins":42,"grams":14,"colors":[{"hex":"#3A6EB5"}]},
          {"id":"PF-sample-desk-organiser","addedAt":1788393600000,"name":"Desk organiser","category":"Functional","tags":["desk"],"material":"PLA","ext":"3mf","favorite":false,"timesPrinted":5,"thumb":false,"estimable":true,"printTimeMins":265,"grams":118,"colors":[{"hex":"#111111"}]},
          {"id":"PF-sample-phone-stand","addedAt":1789171200000,"name":"Phone stand","category":"Functional","tags":["desk"],"material":"PLA","ext":"stl","favorite":false,"timesPrinted":4,"thumb":false,"estimable":true,"colors":[{"hex":"#D92D20"}]},
          {"id":"PF-sample-planter","addedAt":1790467200000,"name":"Hex planter","category":"Decor","tags":["plants"],"material":"PLA Matte","ext":"obj","favorite":false,"timesPrinted":1,"thumb":false,"estimable":true,"colors":[{"hex":"#2E9E4F"}]},
          {"id":"PF-sample-cube","addedAt":1787356800000,"name":"Calibration cube","category":"Tests","tags":["calibration"],"material":"PLA","ext":"gcode","favorite":false,"timesPrinted":14,"thumb":false,"estimable":true,"printTimeMins":18,"grams":7,"colors":[{"hex":"#F28C28"}]},
          {"id":"PF-sample-rocket","addedAt":1788912000000,"name":"Rocket keychain (saved from the web)","category":"Toys","tags":["keychain"],"favorite":false,"timesPrinted":0,"thumb":false,"estimable":false}
        ]
        """#
        return (try? JSONDecoder().decode([LibraryItem].self, from: Data(json.utf8))) ?? []
    }()

    private static let index = LibraryIndex(items)

    static func page(query: String, folder: String, offset: Int = 0, limit: Int = 50,
                     filter: LibraryFilter = LibraryFilter(), sort: LibrarySort = .name, deep: Bool = false) -> LibraryPage {
        index.page(query: query, folder: folder, offset: offset, limit: limit, filter: filter, sort: sort, deep: deep)
    }
}
