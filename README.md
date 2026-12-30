# HC Promet — Sustav prikupljanja, ETL obrade i vizualizacije prometa

Web aplikacija i odvojeni pozadinski ETL proces za neprekidno 24/7 prikupljanje, čišćenje i kartografsku analizu podataka s brojača prometa (`b2b.promet-info.hr` — HC i HAC DATEX II XML).

---

## Arhitektura odvojenih procesa

Sustav je podijeljen u **dva neovisna procesa** koji dijele lokalnu SQLite bazu (`data/hc_traffic.db` u WAL načinu rada):

1. **Proces prikupljanja i ETL obrade (`collector-worker.ts`)**
   - Radi **kontinuirano 24/7**, potpuno neovisno o tome je li itko prijavljen u web sučelje.
   - Svakih 5 minuta **sekvencijalno** (jedan za drugim s pauzom od 1 sekunde i do 3 automatska pokušaja pri mrežnim greškama) dohvaća dva DATEX II XML izvora (`b2b.hac.trafficData` i `b2b.counters.datex`) i sprema sirova mjerenja u tablicu `measurements` (zadnja 24 sata).
   - Automatski čisti anomalije pri izračunu trajnih **podbaza**:
     - `agg_15m` (15-minutni intervali)
     - `agg_1h` (satni intervali)
     - `agg_1d` (dnevni intervali)
   - Dekodira 4-znamenkaste brojače sa smjerom i trakom (`-11` Smjer A vozni trak, `-12` Smjer A pretjecajni trak, `-21` Smjer B vozni trak, `-22` Smjer B pretjecajni trak...).
   - Iz valjanih 15-minutnih mjerenja računa referentnu brzinu **85. percentila ($V_{85}$)** za svaku lokaciju, smjer i traku (`counter_stats`).

2. **Web poslužitelj za vizualizaciju (`server.ts`)**
   - Poslužuje API i React sučelje za pregled karte (intenzitet protoka, pad brzine u odnosu na $V_{85}$, prosječna brzina), grafikone, tablični pregled baze, CSV izvoz i preuzimanje/vraćanje `.db` baze.
   - Kada radi uz odvojeni worker (`EXTERNAL_WORKER=true`), web poslužitelj samo čita i prikazuje podatke koje prikuplja `collector-worker.ts`.

---

## Preporuka za Raspberry Pi (lokalno 24/7 okruženje)

Raspberry Pi je idealan za ovakav sustav jer može neprekidno raditi 24/7 i puniti bazu neovisno o tome koristi li tko web sučelje.

- **Preporučeni uređaj:** Raspberry Pi 4 ili Raspberry Pi 5 (radi i na Pi 3B+ s 1 GB RAM-a, uz sporiji `npm run build`).
- **Operacijski sustav:** **Raspberry Pi OS (64-bit) Lite ili Desktop** (Debian 12 Bookworm / noviji) ili Ubuntu Server 24.04 LTS (`arm64`).
  - *Napomena:* 64-bitni OS (`aarch64`) je snažno preporučen za Node.js 22 LTS i bržu instalaciju paketa `better-sqlite3`.
- **Pohrana (SD kartica / SSD):** Baza se osvježava svakih 5 minuta. Za dugotrajan 24/7 rad preporučuje se kvalitetna *High Endurance* microSD kartica ili USB SSD disk.

---

## Korak po korak: Instalacija na Raspberry Pi / Linux poslužitelj

Sve naredbe u nastavku izvršavate na Raspberry Pi-ju (izravno u terminalu ili putem SSH-a: `ssh korisnik@raspberrypi.local`).

### 1. Ažuriranje sustava i instalacija osnovnih alata

Instalirajte alate potrebne za preuzimanje i kompilaciju nativnog SQLite modula (`better-sqlite3`):

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git unzip ca-certificates build-essential python3 sqlite3
```

### 2. Instalacija Node.js 22 LTS

Provjerite imate li već Node.js 22 (`node -v`). Ako nemate ili imate stariju verziju, instalirajte **Node.js 22 LTS**:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

Provjerite verzije:

```bash
node -v   # mora ispisati v22.x.x
npm -v    # npr. 10.x.x
```

### 3. Postavljanje izvornog koda u `/opt/hc-promet`

Preporučena mapa za trajni Linux servis je `/opt/hc-promet` (predlošci u mapi `deploy/` već su podešeni za tu putanju).

**Ako ste projekt preuzeli kao ZIP arhivu iz AI Studija:**

Prebacite ZIP na Raspberry Pi (npr. putem `scp` s računala):

```bash
# Pokrećete na svom računalu u mapi gdje je preuzeti ZIP:
scp hc-promet.zip pi@raspberrypi.local:/tmp/
```

Zatim na Raspberry Pi-ju raspakirajte projekt u `/opt/hc-promet`:

```bash
sudo mkdir -p /opt/hc-promet
sudo unzip -o /tmp/hc-promet.zip -d /opt/hc-promet
rm -f /tmp/hc-promet.zip
```

*(Ako unutar ZIP-a postoji podmapa, provjerite da se `package.json` i `server.ts` nalaze izravno u `/opt/hc-promet/`.)*

**Ako koristite Git repozitorij:**

```bash
sudo git clone <URL_VASEG_REPOZITORIJA> /opt/hc-promet
```

Privremeno dodijelite vlasništvo svom korisniku za instalaciju paketa i gradnju sučelja:

```bash
sudo chown -R "$USER":"$USER" /opt/hc-promet
cd /opt/hc-promet
```

### 4. Podešavanje konfiguracije (`.env`)

Kopirajte predložak `.env.example` u `.env`:

```bash
cd /opt/hc-promet
cp .env.example .env
nano .env
```

Upišite svoje stvarne postavke u `.env`:

```env
PORT=3000

# Opcionalni početni administrator (ako ADMIN_PASSCODE ostavite prazan,
# prvog administratora kreirate kroz web preglednik pri prvom otvaranju)
ADMIN_USERNAME=admin
ADMIN_PASSCODE=JakaLozinkaZaAdmina123

# Obavezno za automatsko 5-minutno preuzimanje s b2b.promet-info.hr
PROMET_INFO_USERNAME=vase_b2b_korisnicko_ime
PROMET_INFO_PASSWORD=vasa_b2b_lozinka
PROMET_INFO_BEARER_TOKEN=

# Opcionalno: ako želite spremati SQLite bazu na vanjski USB SSD disk
# DATA_DIR=/mnt/ssd/hc-promet-data
```

Spremite datoteku u `nano` editoru (`Ctrl + O`, `Enter`, `Ctrl + X`).

### 5. (Opcionalno) Prijenos postojeće baze s `majstor2.ai.studio`

Ako želite nastaviti s postojećim podacima koji su već prikupljeni u cloud verziji:
1. Otvorite `majstor2.ai.studio`, prijavite se kao administrator i idite na karticu **Sustav i ETL**.
2. Kliknite **Preuzmi bazu (.db)**.
3. Preuzetu datoteku prebacite na Raspberry Pi u `/opt/hc-promet/data/hc_traffic.db`:
   ```bash
   mkdir -p /opt/hc-promet/data
   # S vašeg računala:
   scp ~/Downloads/hc_promet_baza_*.db pi@raspberrypi.local:/opt/hc-promet/data/hc_traffic.db
   ```
   *(Alternativno, bazu možete učitati i naknadno kroz web sučelje na Pi-ju putem gumba **Učitaj bazu (.db)**.)*

### 6. Instalacija ovisnosti i izgradnja produkcijske aplikacije

```bash
cd /opt/hc-promet
npm install
npm run build
```

> **Napomena:** `npm install` instalira i `tsx` te gradi `better-sqlite3` za ARM64 arhitekturu. Ako gradnja potraje 1–2 minute na Raspberry Pi-ju, pričekajte da završi bez grešaka.

### 7. Brzo probno pokretanje (ručni test)

Prije postavljanja automatskog pokretanja možete testirati rade li oba procesa ispravno:

```bash
cd /opt/hc-promet
chmod +x start.sh
./start.sh
```

Trebali biste vidjeti ispis da su pokrenuta 2 odvojena procesa i lokalna adresa (npr. `http://192.168.x.x:3000`). Otvorite tu adresu u pregledniku na svom računalu i provjerite prikupljaju li se podaci u **Sustav i ETL**. Nakon provjere zaustavite test pritiskom na `Ctrl + C`.

---

## Trajni 24/7 rad kao Linux servis (`systemd`) — Preporučeno

Da bi se prikupljanje i web poslužitelj **automatski pokretali pri svakom paljenju Raspberry Pi-ja** i automatski ponovno pokretali u slučaju pada ili nestanka struje, postavite priložene `systemd` servise.

### 1. Postavljanje korisničkih dozvola (`www-data`)

Servisne datoteke u `deploy/` pokreću procese pod sistemskim korisnikom `www-data`:

```bash
sudo mkdir -p /opt/hc-promet/data /opt/hc-promet/seed
sudo chown -R www-data:www-data /opt/hc-promet
sudo chmod 600 /opt/hc-promet/.env
```

> **Ako ste u `.env` postavili vanjsku mapu za `DATA_DIR` (npr. `/mnt/ssd/hc-promet-data`):**
> 1. Dodijelite prava korisniku `www-data`: `sudo chown -R www-data:www-data /mnt/ssd/hc-promet-data`
> 2. U obje datoteke `deploy/hc-promet-collector.service` i `deploy/hc-promet.service` promijenite redak `ReadWritePaths=/opt/hc-promet/data` u `ReadWritePaths=/opt/hc-promet/data /mnt/ssd/hc-promet-data`.

### 2. Instalacija i pokretanje oba servisa

```bash
cd /opt/hc-promet
sudo cp deploy/hc-promet-collector.service /etc/systemd/system/hc-promet-collector.service
sudo cp deploy/hc-promet.service /etc/systemd/system/hc-promet.service
sudo systemctl daemon-reload
sudo systemctl enable --now hc-promet-collector hc-promet
```

Što sada radi na vašem Raspberry Pi-ju:
- **`hc-promet-collector.service`** radi 24/7 u pozadini, svakih 5 minuta preuzima DATEX II podatke s `b2b.promet-info.hr` i računa `15m` / `1h` / `24h` podbaze te $V_{85}$ **čak i kada nitko nije prijavljen niti ima otvoren preglednik**.
- **`hc-promet.service`** poslužuje web aplikaciju na portu `3000` (s `EXTERNAL_WORKER=true`).

### 3. Provjera statusa i praćenje zapisa (logova)

Provjera rade li oba servisa (`active (running)`):

```bash
sudo systemctl status hc-promet-collector hc-promet
```

Praćenje rada prikupljanja u stvarnom vremenu:

```bash
sudo journalctl -u hc-promet-collector -f
```

Praćenje rada web poslužitelja:

```bash
sudo journalctl -u hc-promet -f
```

Ponovno pokretanje oba servisa (npr. nakon promjene `.env` datoteke):

```bash
sudo systemctl restart hc-promet-collector hc-promet
```

Zaustavljanje servisa:

```bash
sudo systemctl stop hc-promet hc-promet-collector
```

---

## Pristup aplikaciji iz lokalne mreže (i izvana)

### Unutar kućne / uredske mreže (LAN / Wi-Fi)

Saznajte IP adresu Raspberry Pi-ja:

```bash
hostname -I
```

Zatim u pregledniku na računalu ili mobitelu u istoj mreži otvorite:

- `http://<IP-ADRESA-RASPBERRY-PIJA>:3000` (npr. `http://192.168.1.50:3000`)
- ili ako je aktivan mDNS (`avahi-daemon`): `http://raspberrypi.local:3000`

Ako na Raspberry Pi-ju koristite `ufw` vatrozid, dopustite port `3000`:

```bash
sudo ufw allow 3000/tcp
```

### Siguran pristup izvan lokalne mreže (preporuka)

Ako aplikaciji želite pristupati i izvan lokalne mreže, **nemojte** otvarati port `3000` izravno bez enkripcije. Preporučene sigurne opcije su:
- **VPN / Mesh mreža** (npr. **Tailscale** ili **WireGuard** na Raspberry Pi-ju) — najjednostavnije i najsigurnije za privatni pristup bez otvaranja portova na ruteru.
- **Reverse proxy s HTTPS-om** (npr. Nginx + Let's Encrypt certifikat ili Cloudflare Tunnel) ispred `http://127.0.0.1:3000`.

---

## Alternativa: Pokretanje putem Dockera (`docker compose`)

Ako na Raspberry Pi-ju (64-bit) već koristite Docker, projekt sadrži `docker-compose.yml` koji pokreće dva odvojena spremnika (`hc-promet-collector` i `hc-promet-web`) nad zajedničkim `./data` volumenom:

```bash
cd /opt/hc-promet
cp .env.example .env
# Uredite .env s pristupnim podacima
docker compose up -d --build
```

Korisne Docker naredbe:

```bash
# Pregled logova prikupljanja i weba
docker compose logs -f hc-promet-collector
docker compose logs -f hc-promet-web

# Zaustavljanje (baza u ./data ostaje sačuvana)
docker compose down
```

---

## Sigurnosna kopija (backup) i ažuriranje aplikacije

### Sigurnosna kopija baze podataka

- **Putem web sučelja:** Kartica **Sustav i ETL** → **Preuzmi bazu (.db)** (sigurno izrađuje konzistentnu SQLite kopiju dok sustav radi).
- **Putem Linux naredbe (sigurno u WAL načinu rada):**
  ```bash
  sudo sqlite3 /opt/hc-promet/data/hc_traffic.db ".backup '/home/$USER/hc_promet_backup_$(date +%F).db'"
  ```

### Ažuriranje koda na noviju verziju jednom naredbom (`update.sh`)

Priložena skripta `update.sh` automatski izrađuje sigurnosnu kopiju postojeće baze, zaustavlja servise, ažurira kod **bez diranja `.env` i `data/`**, izvršava `npm install && npm run build`, vraća dozvole za `www-data` i ponovno pokreće oba servisa:

**1. Ažuriranje iz ZIP arhive preuzete iz AI Studija:**

```bash
# S računala prebacite ZIP na Raspberry Pi:
scp hc-promet.zip pi@raspberrypi.local:/tmp/

# Na Raspberry Pi-ju pokrenite jednu naredbu:
sudo /opt/hc-promet/update.sh /tmp/hc-promet.zip
```

*(Za prvo postavljanje uz automatsku instalaciju `systemd` servisa dodajte `--install-services`: `sudo /opt/hc-promet/update.sh /tmp/hc-promet.zip --install-services`.)*

**2. Ažuriranje putem Git repozitorija ili ponovni lokalni build:**

```bash
sudo /opt/hc-promet/update.sh --git      # povlači git pull i radi build + restart
sudo /opt/hc-promet/update.sh --rebuild  # samo ponovni build + restart
```

*(Ako koristite Docker umjesto `systemd` servisa, dodajte `--docker`.)*

<details>
<summary>Ručni postupak ažuriranja (ako ne koristite update.sh)</summary>

Pri ažuriranju **nikada nemojte brisati** `/opt/hc-promet/.env` niti mapu `/opt/hc-promet/data/`:

```bash
sudo systemctl stop hc-promet hc-promet-collector
cd /opt/hc-promet

# Raspakirajte novi kod ili povucite promjene (npr. git pull), zatim:
sudo chown -R "$USER":"$USER" /opt/hc-promet
npm install
npm run build

# Vratite vlasništvo za systemd servise i ponovno ih pokrenite:
sudo chown -R www-data:www-data /opt/hc-promet
sudo chmod 600 /opt/hc-promet/.env
sudo systemctl start hc-promet-collector hc-promet
```

</details>

---

## Ostali načini lokalnog pokretanja (Windows / macOS / ručno)

- **Linux / macOS skripta (`start.sh`):**
  - `./start.sh` — pokreće produkcijski build + oba odvojena procesa (`collector-worker.ts` i `server.ts`)
  - `./start.sh --rebuild` — ponovna gradnja sučelja nakon izmjena koda
  - `./start.sh --collector` — pokreće samo proces prikupljanja i ETL obrade
  - `./start.sh --dev` — razvojni način (`npm run dev`)
- **Windows (`pokreni.bat` / `pokreni.ps1`):**
  - Dvokliknite na `pokreni.bat` ili u PowerShellu pokrenite `.\pokreni.ps1` (`-Rebuild`, `-CollectorOnly`, `-Dev`).

---

## Rješavanje čestih problema na Raspberry Pi-ju

1. **Greška pri `npm install` za `better-sqlite3`:**
   - Provjerite jeste li instalirali `build-essential` i `python3` (`sudo apt install -y build-essential python3`) te da koristite **Node.js 22 LTS** (`node -v`).
2. **Servis se stalno restartira (`SQLITE_READONLY` ili `EACCES`):**
   - Provjerite vlasništvo nad bazom i mapom `data/`:
     ```bash
     sudo chown -R www-data:www-data /opt/hc-promet/data
     ```
3. **B2B prikupljanje javlja `Bez B2B tajni`:**
   - Provjerite jesu li `PROMET_INFO_USERNAME` i `PROMET_INFO_PASSWORD` ispravno upisani u `/opt/hc-promet/.env` (bez navodnika i suvišnih razmaka) i ponovno pokrenite servise: `sudo systemctl restart hc-promet-collector hc-promet`.
4. **Web sučelje pokazuje da proces prikupljanja čeka signal:**
   - Provjerite radi li `hc-promet-collector`: `sudo systemctl status hc-promet-collector` i pogledajte zadnje zapise putem `sudo journalctl -u hc-promet-collector -n 50`.
