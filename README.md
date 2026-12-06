# nCore + TorBox Stremio addon (Vercel)

Vékony Stremio addon: **nCore-on keres**, a kiválasztott torrentet **a TorBoxba küldi** (seedeléssel), és a lejátszást **a TorBox CDN-linkjére irányítja**. A videó nem megy át a Vercelen, ezért az ingyenes Hobby csomag elég.

```
Stremio ──/stream──▶ Vercel ──keresés──▶ nCore (IMDb ID, jsons=true)
Stremio ──/play────▶ Vercel ──.torrent──▶ TorBox createtorrent (seed=2)
                         ◀──── kész? requestdl ────┘
Stremio ◀──302────────── TorBox CDN link
```

Nincs külső függőség és adatbázis sem: hogy egy torrent megvan-e már, azt a TorBox saját listájából, info-hash alapján nézi meg.

## Telepítés

1. **GitHub:** hozz létre egy **privát** repót, és töltsd fel ezt a mappát.
2. **Vercel:** *Add New → Project → Import* a repóból. Framework preset: **Other**. Build beállítás nem kell.
3. **Környezeti változók** (*Settings → Environment Variables*), mintának lásd a `.env.example` fájlt:

   | Változó | Kötelező | Leírás |
   |---|---|---|
   | `ADDON_TOKEN` | erősen ajánlott | hosszú véletlen szöveg, az URL része lesz |
   | `NCORE_USERNAME` | igen | nCore felhasználónév |
   | `NCORE_PASSWORD` | igen | nCore jelszó |
   | `NCORE_PASSKEY` | nem | csak ha a .torrent letöltés passkey hibát ad |
   | `TORBOX_API_KEY` | igen | TorBox → Settings → API Key |
   | `TORBOX_SEED` | nem | `2` = mindig seedel (alapértelmezett), `1` = auto, `3` = soha |
   | `PLAY_WAIT_SECONDS` | nem | ennyit vár lejátszáskor a letöltésre (alap: 240) |
   | `MAX_RESULTS` | nem | találatok száma (alap: 25) |

4. **Deploy**, majd nyisd meg: `https://<projekt>.vercel.app/<ADDON_TOKEN>/`
   Ez az oldal kiírja, ha valamelyik változó hiányzik, és megadja a telepítési URL-t.
5. **Stremio:** az *Addons* keresőmezőbe illeszd be ezt:
   `https://<projekt>.vercel.app/<ADDON_TOKEN>/manifest.json`
   A Stremio fiókhoz kötött addonok a TV-n is megjelennek.

A `vercel.json` a frankfurti régiót (`fra1`) állítja be, és a függvény maximum 300 másodpercig futhat.

## Használat

- A listában a ⚡ jel azt jelenti, hogy a torrent már kész a TorBox fiókodban, ezért azonnal indul.
- Ha a torrent még nincs a TorBoxban, az első kattintás hozzáadja, és legfeljebb `PLAY_WAIT_SECONDS` másodpercig vár. Az nCore-ról a TorBox általában gyorsan letölt. Ha a Stremio ennél hamarabb feladja, várj egy kicsit, és kattints újra.
- 🇭🇺 = magyar kategória (`*_hun`).
- Sorozatoknál az epizód- és évadpakkok is megjelennek, és az addon a pakkból a megfelelő epizódfájlt választja.

## Seedelés és hit-and-run

A `.torrent` a te passkey-eddel jön le az nCore-ról, ezért a TorBox seedelése a te fiókodhoz számít. A `TORBOX_SEED=2` beállítással minden torrent seedelni fog. Nézd meg a TorBox csomagodnál, meddig és hány aktív torrentet seedel egyszerre, és hogy ez lefedi-e az nCore seedelési kötelezettségét. Hogy az nCore a seedboxot hogyan kezeli, azt a szabályzatban ellenőrizd.

## Automatikus törlés (Hit'n'Run-figyeléssel)

Az addon a TorBoxból automatikusan törli a **saját maga által hozzáadott** torrenteket (a nevük `ncore-<id>`). A TorBoxba kézzel betett torrentekhez nem nyúl.

| `AUTO_DELETE` | Mikor töröl |
|---|---|
| `off` (alapértelmezett) | soha |
| `hnr` | ha eltelt a `KEEP_HOURS` (alap: 24 óra) **és** az nCore *Hit'n'Run* oldalán (`hitnrun.php`) a torrent hátralévő seedelési ideje `-`, vagyis teljesült |
| `always` | ha eltelt a `KEEP_HOURS`, az nCore ellenőrzése nélkül (pl. prémiummal, ahol a HnR nullázódik) |

- `hnr` módban az nCore listáján nem szereplő torrentet alapból megtartja. A `HNR_DELETE_UNLISTED=1` beállítással azt is törli.
- **Mikor fut:**
  - minden forráslista-kérésnél, legfeljebb 30 percenként,
  - naponta egyszer a Vercel Cron-nal (05:17 magyar idő szerint). Ehhez állítsd be a `CRON_SECRET` változót, mert a Vercel ezzel hitelesíti a hívást.
- **Előnézet törlés nélkül:** `https://<projekt>.vercel.app/<ADDON_TOKEN>/cleanup?dry=1`. Megmutatja, mi törlődne, és mi miért marad meg.
- **Azonnali futtatás:** `…/<ADDON_TOKEN>/cleanup`

### HnR-mentő (`HNR_RESCUE=1`)
Akkor hasznos, ha egy torrentet a TorBoxból már töröltél (kézzel vagy korábban), de az nCore szerint még seedelni kell.
- **Mit csinál:** a takarításkor végignézi a *Hit'n'Run* listát. Ami még tartozik, és nincs a TorBoxban, azt újra letölti az nCore-ról, és `seed=2` (mindig seedel) beállítással visszateszi.
- **Ha más néven már bent van:** ha ugyanaz a torrent kézzel, más néven már a TorBoxban van, azt felismeri (info-hash alapján), és nem duplikálja.
- **Korlát:** egyszerre legfeljebb `HNR_RESCUE_MAX` (alap: 2) tartozás miatti torrent seedel. A többi a következő futásnál kerül sorra.
- **Ha letelt a kötelezettség:** a meglévő takarítás `hnr` módban magától törli.
- **Előnézet:** a `…/cleanup?dry=1` cím `rescue` része megmutatja, mit töltene vissza.
- **Prémium mellett:** ha az nCore prémiumod miatt a HnR havonta nullázódik, nincs rá szükség.

## Hibaelhárítás

- **„nCore belépés: captchát kér”:** a Vercel adatközponti IP-jét az nCore gyanúsnak találhatja. Lépj be egyszer böngészőből, majd próbáld újra. Ha tartósan fennáll, a keresést a VPS-eden kell futtatni (például ugyanez a kód `npm run dev`-vel), és a Vercel csak a TorBox részt intézi.
- **„nem JSON választ kaptam”:** az nCore kiléptetett, vagy megváltozott a keresési felület. A Vercel *Logs* fülén látod a részleteket.
- **A hibák Stremióban:** a stream listában egy „nCore ⚠️” sor jelenik meg a hibaüzenettel.

## Helyi futtatás és teszt

```bash
cp .env.example .env    # töltsd ki
npm run dev             # http://localhost:7000/<token>/manifest.json
npm test                # offline teszt, hamis nCore/TorBox válaszokkal
```

Node.js 20 vagy újabb kell hozzá.
