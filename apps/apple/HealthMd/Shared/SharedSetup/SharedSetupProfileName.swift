import Foundation

/// Shared Setup names compare folded scalar values without Swift String's canonical equivalence.
enum SharedSetupProfileName {
    private nonisolated static let folds: [UInt32: [UInt32]] = Dictionary(
        uniqueKeysWithValues: sharedSetupCaseFold.split(whereSeparator: \.isWhitespace).map { row in
            let fields = row.split(separator: ":")
            return (UInt32(fields[0], radix: 16)!, fields[1].split(separator: ".").map { UInt32($0, radix: 16)! })
        }
    )
    private nonisolated static let trimCharacters = CharacterSet(
        charactersIn: " \u{9}\u{a}\u{b}\u{c}\u{d}\u{1c}\u{1d}\u{1e}\u{1f}\u{85}\u{a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}"
    )

    nonisolated static func trim(_ name: String) -> String {
        name.trimmingCharacters(in: trimCharacters)
    }

    nonisolated static func isValid(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.elementsEqual(trim(name).utf8) && name.unicodeScalars.count <= 256 &&
            name.unicodeScalars.allSatisfy { scalar in
                scalar.value >= 32 && !(0x7f...0x9f).contains(scalar.value) &&
                    scalar.value != 0x2028 && scalar.value != 0x2029
            }
    }

    nonisolated static func key(_ name: String) -> [UInt32] {
        trim(name).unicodeScalars.flatMap { folds[$0.value] ?? [$0.value] }
    }

    nonisolated static func unique(_ base: String, against existingNames: [String]) -> String {
        let taken = Set(existingNames.map(key))
        var name = base
        var suffix = 2
        while taken.contains(key(name)) {
            name = "\(base) \(suffix)"
            suffix += 1
        }
        return name
    }
}
