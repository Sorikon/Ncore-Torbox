# Változásnapló

## 1.1.3 (2027-01-01)

### A kiadásjelöltből (1.1.3-rc.1) átvett javítások
- Ha egy csomagban közös és külön epizódfájl is van, és a közös fájl kizárt részt tartalmaz, a tiszta külön fájl elindítható.
- A felsorolt részek (`S03E01+E03`) között nem szereplő rész nem számít a fájl részének.
- Az ismétlődő fájlazonosítót tartalmazó TorBox-lista egyértelmű hibaüzenetet ad.
- Hiányos TorBox-lista és folyamatban lévő hozzáadás mellett nem indul második hozzáadás.
- A `/status?id=` visszavonja az igazolást, ha a friss adat szerint a tétel eltűnt vagy más lett.

### Új javítások
- Több részt tartalmazó fájlnevek általános felismerése: minden szokásos Unicode kötőjel, különleges szóközök, vessző, pontosvessző, `&`, `+`, `~`, zárójel, `és`, `meg`, `valamint`, `illetve`, `and`, `to`, `through`, kettőnél több rész, egyjegyű számok, `Episodes 1 and 2`, `1., 2. és 3. rész`.
- Ha a név csak sejteti a második részt (`S03E01 - 02 Cím`, `S03E01 - 24`, `S03E01 … S03E02`), a fájl nem indul el a bizonytalan részhez. Ha a sejtett rész kizárt, a fájl egyáltalán nem indul el.
- Évadhatáron átnyúló név (`S03E10-S04E01`): a másik évad kizárása is megállítja.
- A felbontás, évszám, dátum, kodek, hangsáv, bitmélység, képkockaszám, bitráta és fájlméret nem lesz epizódszám.
- `1. epizód 7.mkv`: a pontos sorszám a rész, az utána álló szám a cím része.
- A javított kiadás jele (`3x01v2`) nem akadályozza a felismerést.

### Beállítások
- A `.env.example` óvatosabb: `CLEANUP_ONLY_ALLOWED=1`. A program alapértéke nem változott.
- Az automatikus törlés és a HnR-mentő alapból továbbra is kikapcsolva.

## 1.1.2
- Létező naptári dátum kell a törléshez, a friss seedadat nem örököl régi megfigyelést.
- Több évados csomagban az évad nélküli fájl nem indul el magától.
- A TorBox várólistájának ellenőrzése, óvatosabb üreslista-kezelés, szigorúbb HnR-oldal-olvasás.

## 1.1.1
- Aláírt tételnevek, pontos azonosítás hash alapján, éles takarítás csak titokkal védett kérésre.
- Időkeret és megszakítás minden külső hívásnál, a titkok kitakarása a naplóban.

## 1.1.0
- Hibás epizód kizárása, részletes állapotoldal, helyi fájlellenőrző.
