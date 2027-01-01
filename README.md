# nCore + TorBox Stremio addon (Vercel)

Verzió: **1.1.3** · [Változásnapló](CHANGELOG.md) · [Részletes GitHub- és Vercel-telepítés](TELEPITES.md)

Vékony Stremio addon: **nCore-on keres**, a kiválasztott torrentet **a TorBoxba küldi** (seedeléssel), és a lejátszást **a TorBox CDN-linkjére irányítja**. A videó nem megy át a Vercelen, ezért az ingyenes Hobby csomag elég.

```
Stremio ──/stream──▶ Vercel ──keresés──▶ nCore (IMDb ID, jsons=true)
Stremio ──/play────▶ Vercel ──.torrent──▶ TorBox createtorrent (seed=2)
                         ◀──── kész? requestdl ────┘
Stremio ◀──302────────── TorBox CDN link
```

Nincs külső függőség és adatbázis sem: hogy egy torrent megvan-e már, azt a TorBox saját listájából, info-hash alapján nézi meg.

## Hibás epizód kizárása

A kiegészítő a TorBox metaadatait ellenőrzi, a videó épségét nem. A hibás részt kézzel, a `BLOCKED_EPISODES` változóban zárhatod ki. Egy bejegyzés egy forrás egyetlen epizódját tiltja:

```dotenv
BLOCKED_EPISODES=0123456789abcdef0123456789abcdef01234567:3:1,ncore-123:2:5
```

- Az azonosító a torrent 40 jegyű hash-e (TorBox: *Copy Hash*) vagy `ncore-<nCore-azonosító>`. Utána az évad és az epizód jön.
- A kizárás a közvetlen lejátszási hívásra is érvényes. A pakk többi része és a másik kiadás választható marad.
- Ha egy fájl több részt tartalmaz, és az egyik kizárt, a másik sem indítható, mert a fájl nem választható szét. A lista ezt kiírja. Ha a másik résznek külön fájlja is van, az elindul.
- A felismert formák például: `S03E01E02`, `S03E01-E03`, `S03E01–02`, `S03E01, E02`, `S03E01 és E02`, `S03E01[E02]`, `3x01 & 3x02`, `01-02-03. rész`, `Episodes 1 and 2`. A kötőjel tartományt, a többi jel felsorolást jelent.
- Ha a név csak sejteti a második részt (`S03E01 - 02 Cím`, `S03E01 - 24`), a fájl a kizárt sejtett rész miatt is megáll. Ha a névben semmi nem utal a második részre, azt a kiegészítő nem tudja észrevenni.
- Epizódszám nélküli indításnál a kizárt részt tartalmazó forrás már a hozzáadás előtt megáll.
- Hash alapú kizárásnál a találat addig látszhat a listában, amíg a hash nem ismert. Az indítás ilyenkor is leáll, és a kizárt rész miatt nem kerül új torrent a TorBoxba.
- Visszavonás: töröld a bejegyzést, majd telepítsd újra (Redeploy).
- A hibás bejegyzés sorszámát a kezdőoldal és a `/status` oldal kiírja, az értékét nem.

## Telepítés

A meglévő repó frissítését és a tesztelést a [TELEPITES.md](TELEPITES.md) ismerteti. Új telepítéshez kövesd az alábbi lépéseket.

1. **GitHub:** hozz létre egy **privát** repót, és töltsd fel ezt a mappát.
2. **Vercel:** *Add New → Project → Import* a repóból. Framework preset: **Other**. Build beállítás nem kell.
3. **Környezeti változók** (*Settings → Environment Variables*), mintának lásd a `.env.example` fájlt:

   | Változó | Kötelező | Leírás |
   |---|---|---|
   | `ADDON_TOKEN` | igen | legalább 16 véletlen karakter, az URL része lesz. Nélküle a kiegészítő csak a saját gépedről érhető el, Vercelen leáll |
   | `NCORE_USERNAME` | igen | nCore felhasználónév |
   | `NCORE_PASSWORD` | igen | nCore jelszó |
   | `NCORE_PASSKEY` | nem | az nCore letöltési kulcsa. Nélküle a szerver maga keresi meg. A kliens egyik esetben sem kapja meg |
   | `TORBOX_API_KEY` | igen | TorBox → Settings → API Key |
   | `TORBOX_SEED` | nem | `2` = mindig seedel (alapértelmezett), `1` = auto, `3` = soha |
   | `PLAY_WAIT_SECONDS` | nem | ennyit vár lejátszáskor a letöltésre (alap: 240) |
   | `MAX_RESULTS` | nem | találatok száma (alap: 25) |
   | `BLOCKED_EPISODES` | nem | kizárt epizódok, lásd fent |
   | `CRON_SECRET` | nem | a napi takarítás és a kézi éles takarítás titka. Nélküle éles takarítás nem indítható |
   | `STALL_WARN_MINUTES` | nem | ennyi perc megfigyelt változatlanság után javasol továbblépést a `/status` (alap: 30) |

   Üres érték az alapértéket jelenti. A csak szóközt tartalmazó vagy értelmezhetetlen érték hiba: a kezdőoldal és a `/status` a változó nevét kiírja, a takarítás pedig el sem indul. Az `ADDON_TOKEN` a tételek aláírására is szolgál, ezért cseréje után a korábban hozzáadott tételeket indításkor újra azonosítani kell.

4. **Deploy**, majd nyisd meg: `https://<projekt>.vercel.app/<ADDON_TOKEN>/`
   Ez az oldal kiírja, ha valamelyik változó hiányzik, és megadja a telepítési URL-t.
5. **Stremio:** az *Addons* keresőmezőbe illeszd be ezt:
   `https://<projekt>.vercel.app/<ADDON_TOKEN>/manifest.json`
   A Stremio fiókhoz kötött addonok a TV-n is megjelennek.

A `vercel.json` a frankfurti régiót (`fra1`) állítja be, és a függvény maximum 300 másodpercig futhat.

## Használat

- ⚡ = igazolt forrás, és a kért videó elérhető a TorBoxban. A videó hibátlanságát nem jelenti.
- ☑️ = azonos nevű, kész tétel van a TorBoxban. Indításkor a kiegészítő az nCore `.torrent` hash-ével azonosítja. Ilyenek az 1.1.0-s vagy régebbi változattal hozzáadott tételek.
- ❔ vagy ⚠️ = több jelölt vagy kizárt névrokon van. Ezek nem indulnak maguktól a következő résznél.
- Ha a fájl neve és a mappája más részt jelöl, vagy több évados csomagban nem derül ki a fájl évada, a kiegészítő nem választ helyetted, hanem kiírja az okot.
- 📂 = a pontos rész csak a letöltés után, a fájllistából ellenőrizhető.
- Ha egy csomagban több egyformán jó fájl van, a lista fájlonként külön sort ad.
- Ha a torrent még nincs a TorBoxban, az első kattintás hozzáadja, és legfeljebb `PLAY_WAIT_SECONDS` másodpercig vár. Az nCore-ról a TorBox általában gyorsan letölt. Ha a Stremio ennél hamarabb feladja, várj egy kicsit, és kattints újra.
- A `👤 nCore seed` az nCore által jelzett szám. A `TorBox: seeds, peers` a TorBox által éppen látott kapcsolatok száma.
- Állapotok részletesen, teendőkkel: `https://<projekt>.vercel.app/<ADDON_TOKEN>/status`. Csak olvas. Egy torrenthez: `/status?id=<nCore-azonosító>`, kézzel hozzáadott csomaghoz: `/status?tid=<TorBox ID>`. Gépi formában: `format=json`. Az egyedi nézetben másolható hibajelentés is van, amely magától nem megy el.
- 🇭🇺 = magyar kategória (`*_hun`).
- Sorozatoknál az epizód- és évadpakkok is megjelennek, és az addon a pakkból a megfelelő epizódfájlt választja.

## Seedelés és hit-and-run

A TORBOX_SEED=2 beállítás seedelést kér. A TorBox gyorsítótárából kapott találatnál a saját trackerfiókod nem feltétlenül kap seedjóváírást. Nézd meg a TorBox csomagodnál, meddig és hány aktív torrentet seedel egyszerre, és hogy ez lefedi-e az nCore seedelési kötelezettségét. Hogy az nCore a seedboxot hogyan kezeli, azt a szabályzatban ellenőrizd.

## Automatikus törlés (Hit'n'Run-figyeléssel)

Alapból ki van kapcsolva. Törlés csak akkor történik, ha **minden** feltétel teljesül:

1. a TorBox-lista hiánytalan,
2. a tételnek érvényes aláírt neve van (`ncore-<id>-<aláírás>`, ilyet ad az 1.1.1-es és újabb változat), vagy szerepel a `CLEANUP_ALLOW` listában,
3. a hash-e egyezik az nCore azonos számú torrentjével,
4. a létrehozás ideje létező dátum, letelt a `KEEP_HOURS`, és a tételt az adott példány nem játszotta le az elmúlt 6 órában,
5. `hnr` módban az nCore szerint a kötelezettség teljesült,
6. egy közvetlenül a törlés előtti friss lekérés mindezt megerősíti.

| `AUTO_DELETE` | Mikor töröl |
|---|---|
| `off` (alapértelmezett) | soha |
| `hnr` | ha az nCore *Hit'n'Run* oldalán (`hitnrun.php`) a hátralévő seedelési idő `-`, vagyis teljesült |
| `always` | az nCore HnR-listája nélkül is. Bekapcsolt HnR-mentő mellett a tartozó tételt megtartja |

| Beállítás | Jelentés |
|---|---|
| `KEEP_HOURS` | megőrzési idő órában (alap: 24). A `0` azt jelenti, hogy a kész tétel azonnal törölhető |
| `HNR_DELETE_UNLISTED=1` | `hnr` módban a teljes listán nem szereplő tétel is törölhető |
| `CLEANUP_ALLOW` | régi vagy kézzel átnevezett, `ncore-<id>` nevű tételek pontos engedélye: `<TorBox ID>:<hash>`, vesszővel elválasztva. Az előnézet `allowEntry` mezőjéből másolható |
| `CLEANUP_ONLY_ALLOWED=1` | kizárólag a `CLEANUP_ALLOW` listában szereplő tétel törölhető, az aláírt név nem elég |

**Az aláírt név korlátja:** azt igazolja, hogy a név az adott tartalomhoz tartozik. Ha valaki ugyanannak a torrentnek kézzel adja ezt a nevet, a kiegészítő nem tudja megkülönböztetni. Ha ilyen előfordulhat nálad, állítsd be a `CLEANUP_ONLY_ALLOWED=1` értéket.

**A HnR-oldal időmezője:** a nyilvános leírások szerint az élő oldal a `-` és a `36ó 5p` alakot használja. Feltételezésként elfogadja a nap, óra, perc és másodperc kiírt vagy rövidített alakját is. Minden más érték hiányossá teszi a listát, és leállít minden erre épülő törlést és visszatöltést.

- **Előnézet:** `https://<projekt>.vercel.app/<ADDON_TOKEN>/cleanup`. A `planned` a terv, a `deleted` a tényleges törlés, az `uncertain` a bizonytalan kimenetel, a `kept` a megtartás oka. A régi `?run=1` is csak előnézet.
- **Napi futás:** a Vercel Cron, 04 óra UTC körül (a Hobby csomagban az órán belül bármikor). Ehhez `CRON_SECRET` kell.
- **Kézi éles futtatás:** POST kérés a `/cleanup` címre, `Authorization: Bearer <CRON_SECRET>` fejléccel. Példa a TELEPITES.md fájlban.

### HnR-mentő (`HNR_RESCUE=1`)
Akkor hasznos, ha egy torrentet a TorBoxból már töröltél (kézzel vagy korábban), de az nCore szerint még seedelni kell.
- **Mit csinál:** a takarításkor végignézi a *Hit'n'Run* listát. Ami még tartozik, és nincs a TorBoxban, azt újra letölti az nCore-ról, és `seed=2` (mindig seedel) beállítással visszateszi.
- **Ha más néven már bent van:** ha ugyanaz a torrent kézzel, más néven már a TorBoxban van, azt felismeri (info-hash alapján), és nem duplikálja.
- **Korlát:** egyszerre legfeljebb `HNR_RESCUE_MAX` (alap: 2) tartozás miatti torrent lehet bent. A kézzel, más néven hozzáadott tétel és a bizonytalan művelet is foglal helyet.
- **Amit nem igazol:** hogy a seedelés elindult, és hogy az nCore jóváírja. Ezt az nCore-on ellenőrizd.
- **Ha letelt a kötelezettség:** a meglévő takarítás `hnr` módban magától törli.
- **Előnézet:** a `…/cleanup` cím `rescue` része megmutatja, mit töltene vissza.
- **Prémium mellett:** ha az nCore prémiumod miatt a HnR havonta nullázódik, nincs rá szükség.

## Helyi fájlellenőrző

A `tools/ellenorzes.cmd` (Windows) vagy a `tools/ellenorzes.mjs` összeveti a letöltött videót az eredeti `.torrent` darabösszegeivel. Nem használ hálózatot, és nem ír fájlt. Node.js 20 kell hozzá.

| Eredmény | Jelentés | Kilépési kód |
|---|---|---|
| TELJES EGYEZÉS | minden bájt egyezik a torrent darabjaival. A lejátszhatóságról és a kiadás hibátlanságáról nem mond semmit | 0 |
| IGAZOLT ELTÉRÉS | a fájl mérete vagy egy csak hozzá tartozó darab eltér | 1 |
| RÉSZLEGES ELLENŐRZÉS | egy szomszédos fájl hiányzik, a vizsgált részben nincs eltérés | 2 |
| NEM TÁMOGATOTT | csak v2 torrent | 3 |
| NEM ÉRTÉKELHETŐ | a fájl ellenőrzés közben megváltozott | 6 |
| hibaüzenet | hibás paraméter vagy nem olvasható fájl | 4 |
| KÖZÖS DARAB ELTÉR | több fájlhoz tartozó darab tér el, a hibás fájl nem állapítható meg | 5 |

A `.torrent` fájlt ne küldd el senkinek, mert a saját nCore-kulcsod van benne.

## Hibaelhárítás

- **„nCore belépés: captchát kér”:** a Vercel adatközponti IP-jét az nCore gyanúsnak találhatja. Lépj be egyszer böngészőből, majd próbáld újra. Ha tartósan fennáll, a keresést a VPS-eden kell futtatni (például ugyanez a kód `npm run dev`-vel), és a Vercel csak a TorBox részt intézi.
- **„nem JSON választ kaptam”:** az nCore kiléptetett, vagy megváltozott a keresési felület. A Vercel *Logs* fülén látod a részleteket.
- **A hibák Stremióban:** a stream listában egy „nCore ⚠️” sor jelenik meg a hibaüzenettel.

## Helyi futtatás és teszt

```bash
cp .env.example .env    # töltsd ki
npm run dev             # http://localhost:7000/<ADDON_TOKEN>/manifest.json
npm test                # offline teszt, hamis nCore/TorBox válaszokkal
```

Node.js 20 vagy újabb kell hozzá.
