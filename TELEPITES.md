# GitHub- és Vercel-telepítés • 1.1.3

## Frissítés meglévő repóban

1. A jelenlegi `main` ágból hozz létre egy `test-v1.1.3` ágat. A Vercelben ellenőrizd, hogy az éles ág továbbra is a `main`. A kipróbáláshoz használhatsz Preview telepítést vagy külön tesztprojektet. A lent leírt külön repó választható.
2. A csomag tartalma a repó gyökerébe kerüljön. A `package.json`, `vercel.json`, `.gitignore`, `.vercelignore` és `.env.example` a legfelső szinten legyen. A valódi `.env` fájlt ne töltsd fel. A forrás és a frissítő patch közül csak az egyiket használd.
3. Ellenőrizd a Preview környezeti változóit a 2. pontban szereplő lista alapján. Az éles változókat külön kezeld. A `/play` hiányzó találatnál kikapcsolt takarítással is indíthat hozzáadást.
4. Futtasd az `npm test` parancsot Node.js 20 vagy újabb verzióval. A két régi szkript és a 215 teszt után következhet a 3. pontban leírt próba.
5. Csak sikeres ellenőrzés után nyiss vagy egyesíts pull requestet a `main` ágra. Őrizd meg a működő éles telepítés azonosítóját a visszaállításhoz.

## Alternatív telepítés külön projektbe

**Fontos:** a tesztprojekt is a te valódi nCore- és TorBox-fiókodat használja. Ha elindítasz egy olyan találatot, amely még nincs a TorBoxban, az tényleg hozzáadja. Nem ⚡ jelű találatra ezért csak akkor kattints, ha ezt akarod.

## 1. GitHub: külön tesztrepó

1. A GitHubon válaszd a *New repository* gombot. Név: például `ncore-torbox-teszt`, láthatóság: **Private**. A saját fiókodba hozd létre, ne szervezetbe, mert az ingyenes Vercel a szervezetek privát repóit nem telepíti.
2. *uploading an existing file* (vagy *Add file → Upload files*).
3. Nyisd meg a kibontott projekt gyökérmappáját, jelöld ki a **tartalmát** (Ctrl+A), és húzd a böngészőbe. A mappát magát ne, mert akkor a Vercel nem találja a `vercel.json` fájlt.
4. Ellenőrizd a listában: ott van az `api`, `lib`, `test`, `tools` mappa, a `vercel.json` és a `package.json`. Ne legyen köztük `.env`, `.torrent` vagy videó.
5. *Commit changes*.

## 2. Vercel: külön tesztprojekt

1. *Add New → Project*, majd *Import* a tesztrepónál. Ha nem látszik, a GitHub-hozzáférésnél engedélyezd ezt a repót is.
2. Framework Preset: **Other**. Root Directory: maradjon üresen. Build-beállítás nem kell.
3. *Environment Variables*:

```dotenv
ADDON_TOKEN=<legalább 16 új véletlen karakter, ne az éles>
NCORE_USERNAME=<nCore név>
NCORE_PASSWORD=<nCore jelszó>
TORBOX_API_KEY=<TorBox API-kulcs>
PLAY_WAIT_SECONDS=60
AUTO_DELETE=off
HNR_RESCUE=0
HNR_DELETE_UNLISTED=0
CLEANUP_ONLY_ALLOWED=1
BLOCKED_EPISODES=
```

   A `CRON_SECRET` és a `CLEANUP_ALLOW` maradjon ki. Így éles takarítás nem indítható. A `BLOCKED_EPISODES` opcionális. A 7–8. próbához egy saját, már elérhető tesztcsomag első részét zárd ki a README szerint, majd telepítsd újra a tesztváltozatot.
4. *Deploy*.

A Vercelen később módosított változó csak új telepítéssel él: *Deployments → ⋯ → Redeploy*.

Az *Overview* oldalon a *Domains* alatt látható rövid címet használd (például `ncore-torbox-teszt.vercel.app`). A hosszú, véletlen karaktereket tartalmazó telepítési címek Vercel-bejelentkezést kérhetnek, azokkal a Stremio nem működik. Ha a rövid cím is bejelentkezést kér: *Settings → Deployment Protection → Standard Protection*.

## 3. Ellenőrzés ebben a sorrendben

Ha valamelyik lépés nem az elvárt eredményt adja, állj meg ott, és az éles projekthez ne nyúlj.

| | Mit nyiss meg | Mit kell látnod |
|---|---|---|
| 1 | `https://<tesztcím>/<ADDON_TOKEN>/` | „A kötelező beállítások megvannak.”, és nincs HIBÁS sor |
| 2 | `…/<ADDON_TOKEN>/manifest.json` | `"version":"1.1.3"` |
| 3 | `…/<ADDON_TOKEN>/status` | a TorBox-lista `teljes`, a kizárt epizód szerepel |
| 4 | `…/<ADDON_TOKEN>/cleanup` | az indoklás szerint a takarítás ki van kapcsolva |

Stremio: az éles és a teszt kiegészítő azonosítója megegyezik, ezért egyszerre csak az egyik lehet telepítve ugyanazon a fiókon. A teszthez másik Stremio-fiókot használj, vagy távolítsd el az éleset, és a teszt után tedd vissza a saját címével.

| | Próba | Elvárt eredmény |
|---|---|---|
| 5 | egy ⚡ jelű film | elindul, és tekerni is lehet |
| 6 | egy ⚡ jelű sorozatrész, majd a következő rész | mindkettő a megfelelő rész |
| 7 | 3. évad 2. rész a hibás kiadásból, ha a csomag kész | elindul |
| 8 | 3. évad 1. rész | a hibás kiadás hiányzik vagy nem indul el, más kiadás választható |

Egy napig használd így. A Vercel *Logs* oldalán nézd meg, van-e ismétlődő hiba. Naplót és linket ne ossz meg, mert a címekben benne van az `ADDON_TOKEN`.

## 4. Élesítés

1. Az éles Vercel-projekt *Deployments* oldalán jegyezd fel a jelenlegi működő telepítést. Erre tudsz visszaállni.
2. Nézd meg, hogy az éles `ADDON_TOKEN` be van állítva. **Ne cseréld le.** Az `AUTO_DELETE` legyen `off`, a `HNR_RESCUE` legyen `0`.
3. Töltsd fel ugyanezeket a fájlokat az éles repóba. Ha a Vercel a main ágat követi automatikusan, az összevonás éles telepítést indíthat.
4. Ismételd meg az 1–5. ellenőrzést az éles címen. A Stremióban nem kell semmit újratelepíteni.
5. A tesztprojektet a Vercelen utána törölheted.

## 5. Visszaállítás

- **Leggyorsabb:** Vercel → *Deployments* → a feljegyzett korábbi telepítés melletti ⋮ → *Instant Rollback*. Az ingyenes csomagban csak a közvetlenül előző telepítésre lehet visszaállni, ezért az élesítés és a 4. lépés ellenőrzése között ne indíts újabb telepítést. A változók a régi telepítés idejéből maradnak érvényben.
- **Visszaállítás után** az új feltöltések nem élesednek maguktól. Ha újra frissítenél: *Overview → Manage*, és válaszd ki a kívánt telepítést.
- **Kódban:** a GitHubon vond vissza a feltöltő commitot. Ez akkor is működik, ha az *Instant Rollback* már nem ajánlja fel a régi telepítést.

Adatbázis nincs, adatot nem kell visszaállítani. Az 1.1.1 és az 1.1.2 ugyanezeket az aláírt tételneveket használja.

## 6. Ha csak a Vercelen hibázik az nCore-belépés vagy a TorBox

A Vercel az új projekteknek Node.js 26-ot ad, és ott a hálózati kérések HTTP/2-t is használhatnak. A projekt tesztjei Node 20, 22, 24 és 26 alatt futottak, de a valódi nCore-ral és TorBoxszal HTTP/2-n nem. Ha a helyi futtatás jó, a Vercelen viszont hálózati hibát kapsz:

1. Add hozzá ezt a változót: `VERCEL_FETCH_DISABLE_H2=1`, majd *Redeploy*.
2. Ha ez sem segít: *Settings → Build and Deployment → Node.js Version* nem elég, mert a `package.json` felülírja. A `package.json` fájlban írd át a `">=20"` értéket erre: `"24.x"`, és töltsd fel újra.

A „captchát kér” üzenetnél a README Hibaelhárítás része segít.

## 7. Kézi takarítás (alapból nem kell)

Ne kapcsold be a teszt alatt. Ha később szükséged van rá, olvasd el a README *Automatikus törlés* részét, és előbb mindig nézd meg a `/cleanup` előnézetet. Éles futtatás PowerShellből, beállított `CRON_SECRET` mellett:

```powershell
$titok = Read-Host "CRON_SECRET"
Invoke-RestMethod -Method Post -Uri "https://<cím>/<ADDON_TOKEN>/cleanup" -Headers @{ Authorization = "Bearer $titok" }
```

`AUTO_DELETE=hnr` és `CRON_SECRET` együtt a napi automatikus futást is élessé teszi.
