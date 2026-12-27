"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { TvTrailer } from "@/components/display/tv-trailer";
import { safeReload, watchFrozenScreen, watchNewVersion, registerTvBackup } from "@/components/display/safe-reload";
import { HalloweenFrame, HalloweenSpiders } from "@/components/display/halloween";
import { ChristmasFrame, ChristmasHanging, christmasHallTexture, christmasLook } from "@/components/display/craciun";
import { syncTvClock, tvNow, tvNowMs, useTvClockOffset } from "@/components/display/tv-clock";
import { addDays, cinemaDayOf, formatDayMonth, formatTime, formatWeekday, isToday } from "@/lib/dates";
import { youtubeId } from "@/lib/format";
import type { DisplayProgram, DisplayScreening } from "@/server/queries";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Afișajul de pe televizoarele din cinematograf, în spiritul afișului din
   Canva: fundal negru cu punctele aurii de tipar, ora galbenă înclinată, un
   ceas mare.
   Două moduri:
   - fără sală: televizorul de la casierie, toate filmele zilei, pe carduri
     late cu imaginea panoramică a filmului; filmul care rulează are conturul
     galben și un cronometru cu cât mai e din el;
   - cu sală: televizorul de la intrarea sălii — indicatorul sălii cu săgeată
     (în culoarea sălii), trailerul filmului care rulează acum și programul
     sălii. Are trei aranjamente (`model`).
   Totul se calculează în browser din ora curentă; programul se reia din bază
   la fiecare minut, iar pagina se reîncarcă de tot o dată la 12 ore.
   Atenție: browserul cutiilor de pe televizoare e vechi; straturile și
   transformările sunt scrise în CSS simplu (clasele `tv-*` din globals.css).
--------------------------------------------------------------------------- */

const DEFAULT_RUNTIME_MIN = 110;
const REFRESH_MS = 60_000;
const CLOCK_MS = 5_000;
const RELOAD_MS = 12 * 60 * 60_000;
/**
 * Casieria se reîncarcă mai des. Pe 30 octombrie 2026 (13 filme, păianjeni de
 * Halloween) ecranul a înghețat la 18:51, la o oră și jumătate după ultima
 * încărcare, deși codul cutiei încă cerea programul în fiecare minut: placa
 * video nu mai desena, iar paza (watchFrozenScreen) nu vede asta. O
 * reîncărcare golește memoria plăcii; televizoarele sălilor rămân la 12 ore,
 * ca să nu taie trailerele. Cost: ~13 imagini din CDN la fiecare (~1 MB).
 */
const CASHIER_RELOAD_MS = 40 * 60_000;

type Status = "upcoming" | "running" | "ended";
/** Aranjamentul televizorului de sală: 1 bandă sus, 2 coloană, 3 trailer pe tot ecranul. */
export type HallModel = 1 | 2 | 3;
/** Tema de sezon a afișajului. */
export type DisplayTheme = "halloween" | "craciun";
/** Încotro arată săgeata indicatorului. */
export type Direction = "left" | "right";
type Hall = { slug: string; name: string; colorHex: string };

const startOf = (s: DisplayScreening) => new Date(s.startsAt);
const runtimeOf = (s: DisplayScreening) => s.movie.runtimeMin ?? DEFAULT_RUNTIME_MIN;
const endOf = (s: DisplayScreening) => new Date(startOf(s).getTime() + runtimeOf(s) * 60_000);
function statusOf(s: DisplayScreening, now: Date): Status {
  if (now >= endOf(s)) return "ended";
  if (now >= startOf(s)) return "running";
  return "upcoming";
}
const minutesUntil = (date: Date, now: Date) => Math.round((date.getTime() - now.getTime()) / 60_000);
/** „25 MIN” sau „1 H 20” */
const fmtMinutes = (m: number) => (m < 60 ? `${m} MIN` : `${Math.floor(m / 60)} H${m % 60 ? ` ${m % 60}` : ""}`);
const two = (n: number) => String(n).padStart(2, "0");
/** „1:23:45” sau „23:45” */
function fmtCountdown(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}
/**
 * Text în fontul ceasului. Fontul n-are Ă, Ș și Ț: le compunem din litera de
 * bază plus semnul pus deasupra/dedesubt, ca să nu sară în alt font.
 */
const MARKS: Record<string, [string, "breve" | "comma"]> = {
  Ă: ["A", "breve"],
  Ș: ["S", "comma"],
  Ț: ["T", "comma"],
};
function PosterText({ text }: { text: string }) {
  return (
    <>
      {[...text].map((ch, i) => {
        const mark = MARKS[ch];
        return mark ? (
          <span key={i} className={`tv-mark tv-mark-${mark[1]}`}>
            {mark[0]}
          </span>
        ) : (
          ch
        );
      })}
    </>
  );
}
const dateLabel = (date: Date) => `${formatWeekday(date).toUpperCase()}, ${formatDayMonth(date).toUpperCase()}`;
const metaOf = (s: DisplayScreening) =>
  [s.is3D ? "3D" : "2D", s.isDubbed ? "Dublat" : "Subtitrat", s.movie.genres?.split(",")[0]?.trim(), `${runtimeOf(s)} min`]
    .filter(Boolean)
    .join(" · ");

/**
 * Ziua afișată: azi, cât mai e ceva de văzut; după ultimul film, mâine.
 * Ziua cinematografului se termină la 05:00, nu la miezul nopții (vezi
 * `cinemaDayOf`): filmele de la 23:30 din nopțile cu program prelungit rămân
 * pe ecran și după 00:00, cât rulează. „Mâine” se scrie doar când ziua
 * afișată chiar e altă dată decât azi.
 */
function pickDay(screenings: DisplayScreening[], now: Date) {
  const day = cinemaDayOf(now);
  const today = screenings.filter((s) => isToday(cinemaDayOf(startOf(s)), day));
  const tomorrow = screenings.filter((s) => isToday(cinemaDayOf(startOf(s)), addDays(day, 1)));
  const todayLeft = today.some((s) => statusOf(s, now) !== "ended");
  if (todayLeft || tomorrow.length === 0) return { list: today, isTomorrow: false };
  // după 00:00, „mâine” e deja azi
  return { list: tomorrow, isTomorrow: !isToday(startOf(tomorrow[0]), now) };
}

export function DisplayBoard({
  program,
  hallSlug,
  sound = false,
  model = 3,
  direction = "left",
  quality = 480,
  debug = false,
  theme,
}: {
  program: DisplayProgram;
  hallSlug?: string;
  sound?: boolean;
  model?: HallModel;
  direction?: Direction;
  /** Rezoluția trailerului cerută de la YouTube, în linii. */
  quality?: number;
  /** Scrie pe ecran ce face playerul (diagnostic pe cutie). */
  debug?: boolean;
  /** Tema de sezon („halloween” sau „craciun”, vezi seasonTheme). */
  theme?: DisplayTheme;
}) {
  const router = useRouter();
  // pornește de la ora serverului, ca HTML-ul să fie identic la hidratare
  const [now, setNow] = useState(() => new Date(program.generatedAt));
  const clockOffset = useTvClockOffset();
  // când aflăm ora serverului, ceasul de pe ecran se mută imediat, nu peste 5 s
  useEffect(() => {
    if (clockOffset !== 0) setNow(tvNow());
  }, [clockOffset]);

  useEffect(() => {
    // ora reală, imediat după hidratare, apoi din 5 în 5 secunde; ceasul
    // cutiei e corectat după ora serverului (tv-clock), nu luat ca atare
    const stopSync = syncTvClock();
    const first = window.setTimeout(() => setNow(tvNow()), 0);
    const clock = window.setInterval(() => setNow(tvNow()), CLOCK_MS);
    const refresh = window.setInterval(() => router.refresh(), REFRESH_MS);
    const reload = window.setTimeout(safeReload, hallSlug ? RELOAD_MS : CASHIER_RELOAD_MS);
    const stopWatch = watchFrozenScreen();
    const stopVersion = watchNewVersion();
    registerTvBackup();
    return () => {
      stopSync();
      window.clearTimeout(first);
      window.clearInterval(clock);
      window.clearInterval(refresh);
      window.clearTimeout(reload);
      stopWatch();
      stopVersion();
    };
  }, [router, hallSlug]);

  const hall = hallSlug ? program.halls.find((h) => h.slug === hallSlug) : undefined;
  const scoped = hall ? program.screenings.filter((s) => s.hall.slug === hall.slug) : program.screenings;
  const day = pickDay(scoped, now);
  const dayDate = day.list[0] ? startOf(day.list[0]) : addDays(now, day.isTomorrow ? 1 : 0);

  if (hall) {
    // trailerul e al filmului care rulează acum în sală; între filme, al celui care urmează
    const featured =
      scoped.find((s) => statusOf(s, now) === "running") ?? scoped.find((s) => statusOf(s, now) === "upcoming");
    const view: HallView = { hall, direction, featured, list: day.list, now, date: dayDate, isTomorrow: day.isTomorrow, sound, quality, debug, theme };
    if (model === 2) return <HallColumn {...view} />;
    if (model === 3) return <HallFullscreen {...view} />;
    return <HallBand {...view} />;
  }

  return (
    <div
      className={cn(
        "tv-canva relative flex h-full w-full flex-col px-[1.4vw] py-[1.6vh]",
        theme === "halloween" && "tv-halloween",
        theme === "craciun" && `tv-craciun tv-craciun-${christmasLook(now)}`,
      )}
    >
      {theme === "halloween" ? <HalloweenSpiders /> : null}
      {theme === "craciun" ? <ChristmasHanging look={christmasLook(now)} /> : null}
      <header className="grid grid-cols-[1fr_auto_1fr] items-center">
        <p className="poster-type text-[2.1vw] leading-none tracking-[0.04em]">
          <PosterText text={`${day.isTomorrow ? "PROGRAM MÂINE · " : ""}${dateLabel(dayDate)}`} />
        </p>
        <p className="poster-type text-[3.9vw] leading-none" aria-label="Ora curentă">
          {formatTime(now)}
        </p>
        <span />
      </header>
      <main className="min-h-0 flex-1 pb-[1.4vh] pt-[3.4vh]">
        <CardGrid list={day.list} now={now} halls={program.halls} />
      </main>
    </div>
  );
}

/* ------------------------------ casierie ------------------------------ */

/** Câte carduri încap pe ecranul casieriei (4 × 2), ca în afișul din Canva. */
const MAX_CARDS = 8;
/**
 * Peste câte filme renunțăm la cardurile împărțite: cu 9–10 filme se împart
 * doar unul-două carduri (aceeași sală, unul după altul), ca în afișul Canva;
 * cu mai multe (weekend de Halloween, 13), perechile ar ieși amestecate, așa
 * că toate stau pe trei rânduri de carduri întregi, în ordinea orelor.
 */
const DENSE_FROM = 10;
const DENSE_ROWS = 3;

/** Împarte lista pe `rows` rânduri, în ordine; rândurile de sus primesc cardurile în plus. */
function rowsOf<T>(list: T[], rows: number): T[][] {
  const out: T[][] = [];
  let at = 0;
  for (let r = 0; r < rows; r++) {
    const size = Math.floor(list.length / rows) + (r < list.length % rows ? 1 : 0);
    if (size > 0) out.push(list.slice(at, at + size));
    at += size;
  }
  return out;
}

/**
 * Împarte proiecțiile în carduri. Cât încap, fiecare film are cardul lui. Când
 * sunt mai multe decât 8, filmele care rulează unul după altul în aceeași sală
 * (cele mai lipite întâi) împart un card, pe jumătate — exact ca în afișul din
 * Canva (de ex. LEGO 14:45 și Batman 15:30 în primul card).
 */
function toSlots(list: DisplayScreening[]): DisplayScreening[][] {
  const slots = list.map((s) => [s]);
  while (slots.length > MAX_CARDS) {
    let best = -1;
    let bestGap = Infinity;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].length > 1) continue;
      const a = slots[i][0];
      // următorul film din aceeași sală, încă singur pe card
      const j = slots.findIndex((x, k) => k > i && x.length === 1 && x[0].hall.slug === a.hall.slug);
      if (j < 0) continue;
      const gap = startOf(slots[j][0]).getTime() - endOf(a).getTime();
      if (gap < bestGap) {
        bestGap = gap;
        best = i;
      }
    }
    if (best < 0) break;
    const a = slots[best][0];
    const j = slots.findIndex((x, k) => k > best && x.length === 1 && x[0].hall.slug === a.hall.slug);
    slots[best] = [a, slots[j][0]];
    slots.splice(j, 1);
  }
  return slots;
}

/** Cel mult atâtea filme pe sală încap pe un rând al casieriei (7 la „Crăciun la cinema”, 19–23 dec. 2026). */
const MAX_PER_HALL_ROW = 7;
/** De la atâtea filme pe rând, cardurile sunt înguste și scrisul de pe ele se micșorează. */
const TIGHT_FROM = 6;

/**
 * Câte un rând pe sală, filmele în ordinea orelor (5 cu 5 în săptămâna din
 * 9 noiembrie 2026), ca în afișul din Canva, dar fără etichete deasupra: sala
 * e scrisă pe fiecare card. Teo nu vrea cardurile împărțite pe jumătate.
 * Întoarce null dacă vreo sală are prea multe filme pentru un rând.
 */
function hallRowsOf(list: DisplayScreening[], halls: Hall[]) {
  const rows = halls.map((hall) => list.filter((s) => s.hall.slug === hall.slug)).filter((r) => r.length > 0);
  if (rows.length === 0 || rows.length > 2 || rows.some((r) => r.length > MAX_PER_HALL_ROW)) return null;
  return rows;
}

function CardGrid({ list, now, halls }: { list: DisplayScreening[]; now: Date; halls: Hall[] }) {
  // și cu 4 + 4 filme: rândul de sus e Sala Roșie, cel de jos Sala Albastră, ca în Canva
  const hallRows = hallRowsOf(list, halls);
  if (hallRows) {
    // carduri la fel de late pe ambele rânduri; sala cu mai puține filme stă centrată (cerut de Teo)
    const cols = Math.max(...hallRows.map((r) => r.length));
    const tight = cols >= TIGHT_FROM;
    const gap = tight ? 1 : 1.4;
    return (
      <div className="flex h-full flex-col gap-y-[4.5vh]">
        {hallRows.map((row) => (
          <ul
            key={row[0].id}
            className="flex min-h-0 flex-1 justify-center"
            style={{ columnGap: `${gap}vw` }}
          >
            {row.map((x) => (
              <li
                key={x.id}
                className={cn("relative min-h-0 shrink-0", isLit(x, now) && "z-10")}
                style={{ width: `calc((100% - ${(cols - 1) * gap}vw) / ${cols})` }}
              >
                <FilmCard screening={x} now={now} mid tight={tight} />
              </li>
            ))}
          </ul>
        ))}
      </div>
    );
  }
  if (list.length === 0) {
    return (
      <p className="display tv-muted flex h-full items-center justify-center text-[2.4vw]">
        Nicio proiecție programată.
      </p>
    );
  }
  if (list.length > DENSE_FROM) {
    // program prelungit: toată ziua pe trei rânduri de carduri întregi, în
    // ordinea orelor, cele în plus pe primele rânduri (13 → 5 sus, 4 la
    // mijloc, 4 jos); filmele terminate rămân la locul lor, ca la afiș
    return (
      <div className="flex h-full flex-col gap-y-[4.5vh]">
        {rowsOf(list, DENSE_ROWS).map((row) => (
          <ul
            key={row[0].id}
            className="grid min-h-0 flex-1 gap-x-[1.4vw]"
            style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}
          >
            {row.map((x) => (
              <li key={x.id} className={cn("relative min-h-0", isLit(x, now) && "z-10")}>
                <FilmCard screening={x} now={now} mid />
              </li>
            ))}
          </ul>
        ))}
      </div>
    );
  }
  return (
    <ul className="grid h-full auto-rows-fr grid-cols-4 gap-x-[1.4vw] gap-y-[4.5vh]">
      {toSlots(list).map((slot) =>
        slot.length === 1 ? (
          <li key={slot[0].id} className={cn("relative min-h-0", isLit(slot[0], now) && "z-10")}>
            <FilmCard screening={slot[0]} now={now} />
          </li>
        ) : (
          <li key={slot[0].id} className={cn("relative flex min-h-0 flex-col gap-[3.4vh]", slot.some((x) => isLit(x, now)) && "z-10")}>
            {slot.map((x) => (
              <div key={x.id} className="relative min-h-0 flex-1">
                <FilmCard screening={x} now={now} half />
              </div>
            ))}
          </li>
        ),
      )}
    </ul>
  );
}

/** Cardul e luminat (rulează sau începe curând): stă deasupra vecinilor. */
const isLit = (s: DisplayScreening, now: Date) => {
  const status = statusOf(s, now);
  return status === "running" || (status === "upcoming" && isSoon(s, now));
};

/**
 * Cardul lat al unui film: imaginea panoramică sus, cu ora galbenă înclinată
 * peste colț și sala în colțul opus, topită într-un gradient spre corpul
 * cardului; dedesubt titlul și starea. Filmul care rulează are tot conturul
 * galben, cu un halo care pulsează, și cronometrul cu cât mai e din film.
 * `half`: jumătate de card (două filme în aceeași sală, unul după altul).
 */
function FilmCard({
  screening: s,
  now,
  half = false,
  mid = false,
  tight = false,
}: {
  screening: DisplayScreening;
  now: Date;
  half?: boolean;
  /** Card de mărime medie (trei rânduri, program prelungit): fără spațiul rezervat imaginii. */
  mid?: boolean;
  /** Card îngust (7 filme pe rând): ora, sala, titlul și timpul scrise mai mic, ca să nu se calce. */
  tight?: boolean;
}) {
  const status = statusOf(s, now);
  const running = status === "running";
  const firstGenre = s.movie.genres?.split(",")[0]?.trim();
  // posterul din afișul Canva (cerut de Teo pe 9 noiembrie 2026), nu imaginea lată de la TMDB
  const image = s.movie.posterUrl ?? s.movie.backdropUrl;
  const soon = status === "upcoming" && isSoon(s, now);

  return (
    <div className="relative h-full">
      <span
        className={cn(
          "poster-type tv-tilt pointer-events-none absolute left-[0.4vw] z-20 leading-none",
          half || tight ? "-top-[2vh] text-[2.2vw]" : "-top-[2.4vh] text-[2.6vw]",
        )}
      >
        {formatTime(startOf(s))}
      </span>
      {/* 3D ca în afișul din Canva: în colțul din dreapta-jos, ieșit peste margine */}
      {s.is3D ? (
        <span
          className={cn(
            "poster-type tv-tilt pointer-events-none absolute -right-[0.5vw] z-20 leading-none",
            half || tight ? "-bottom-[1.6vh] text-[2.2vw]" : "-bottom-[2vh] text-[2.6vw]",
          )}
        >
          3D
        </span>
      ) : null}
      <div className="relative h-full rounded-[1vw]">
        {running ? <span className="tv-running" aria-hidden="true" /> : null}
        <div className="relative flex h-full flex-col overflow-hidden rounded-[1vw] bg-[#101014] shadow-[0_2vh_4vh_-1.5vh_rgba(0,0,0,0.7)]">
          {/* Imaginea umple cardul până jos; peste ea, un gradient o topește
              în negrul cu detaliile. E cerută mare și puțin comprimată:
              cutiile raportează ecranul mai mic decât e. */}
          {image ? (
            <Image src={image} alt="" fill sizes={mid ? "25vw" : "60vw"} quality={90} className="object-cover object-top" />
          ) : (
            <div className="tv-layer flex items-center justify-center bg-[#1a1308] p-[1vw] text-center">
              <span className="display text-[1.5vw] text-white">{s.movie.title}</span>
            </div>
          )}
          <span className="tv-fade" aria-hidden="true" />
          <span
            className={cn(
              "ticket absolute right-[0.6vw] top-[0.6vw] z-10 rounded-full leading-none tracking-[0.08em] text-white shadow-[0_0.3vh_1vh_rgba(0,0,0,0.5)]",
              tight
                ? "px-[0.5vw] py-[0.4vh] text-[0.85vw]"
                : half || mid
                  ? "px-[0.7vw] py-[0.4vh] text-[1.15vw]"
                  : "px-[0.9vw] py-[0.5vh] text-[1.5vw]",
            )}
            style={{ backgroundColor: s.hall.colorHex }}
          >
            {s.hall.name.toUpperCase()}
          </span>
          {half || mid ? null : <div className="tv-image-space" />}

          <div
            className={cn(
              "relative flex min-h-0 flex-1 flex-col justify-end px-[0.9vw]",
              half ? "gap-[0.4vh] pb-[2.4vh]" : mid ? "gap-[0.5vh] pb-[2.8vh]" : "gap-[0.8vh] pb-[3.2vh]",
            )}
          >
            <p
              className={cn(
                "display text-white [overflow-wrap:anywhere]",
                half
                  ? "line-clamp-1 text-[1.75vw] leading-[1.1]"
                  : tight
                    ? "line-clamp-4 text-[1.5vw] leading-[1.08]"
                    : mid
                    ? "line-clamp-2 text-[2vw] leading-[1.06]"
                    : "line-clamp-2 text-[2.3vw] leading-[1.08]",
              )}
            >
              {/* numărul de la final („Singur acasă 2”) nu rămâne singur pe rând */}
              {s.movie.title.replace(/ (\d+)$/, "\u00a0$1")}
            </p>
            <div className="flex items-end justify-between gap-[0.8vw]">
              <p className={cn("tv-muted min-w-0 leading-tight", tight ? "line-clamp-1 text-[0.95vw]" : half || mid ? "line-clamp-1 text-[1.15vw]" : "line-clamp-2 text-[1.45vw]")}>
                {/* pe cardurile medii, înguste, doar dublat/subtitrat: restul ieșea tăiat („Dublat · …”) */}
                {mid ? (s.isDubbed ? "Dublat" : "Subtitrat") : [s.isDubbed ? "Dublat" : "Subtitrat", firstGenre, `${runtimeOf(s)} min`].filter(Boolean).join(" · ")}
              </p>
              <FilmStatus screening={s} status={status} soon={soon} now={now} small={half || tight} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Cu cât filmul începe mai devreme de atât, timpul clipește roșu (pentru tehnicieni). */
const SOON_MIN = 10;
const isSoon = (s: DisplayScreening, now: Date) => {
  const start = startOf(s);
  return isToday(start, now) && start.getTime() - now.getTime() <= SOON_MIN * 60_000;
};

/** Dreapta-jos a cardului: cât mai e din film sau în cât începe. */
function FilmStatus({
  screening: s,
  status,
  soon,
  now,
  small = false,
}: {
  screening: DisplayScreening;
  status: Status;
  soon: boolean;
  now: Date;
  /** pe jumătatea de card: scris mai mic */
  small?: boolean;
}) {
  const label = small ? "text-[1vw]" : "text-[1.25vw]";
  const value = small ? "text-[2.2vw]" : "text-[3vw]";
  if (status === "running") {
    return (
      <div className="ticket shrink-0 text-right leading-none">
        <span className={cn("flex items-center justify-end gap-[0.4vw] tracking-[0.14em] text-brand-yellow", label)}>
          <span className="tv-live size-[0.7vw] rounded-full bg-brand-yellow" />
          RULEAZĂ
        </span>
        <Countdown until={endOf(s)} now={now} className={cn("tv-countdown mt-[0.5vh] tabular-nums tracking-[0.04em] text-white", value)} />
      </div>
    );
  }
  if (status !== "upcoming") return null;
  const start = startOf(s);
  if (soon) {
    // o singură animație pe tot blocul, ca eticheta și timpul să clipească deodată
    return (
      <div className="ticket tv-soon shrink-0 rounded-[0.7vw] px-[0.7vw] pb-[0.5vh] pt-[0.7vh] text-center leading-none text-white">
        <span className={cn("block tracking-[0.16em]", small ? "text-[0.95vw]" : "text-[1.15vw]")}>ÎNCEPE ÎN</span>
        <Countdown until={start} now={now} className={cn("tv-countdown mt-[0.3vh] tabular-nums tracking-[0.04em]", value)} />
      </div>
    );
  }
  const today = isToday(start, now);
  return (
    <div className="ticket shrink-0 text-right leading-none">
      <span className={cn("tv-dim block tracking-[0.14em]", label)}>ÎNCEPE ÎN</span>
      <span className={cn("mt-[0.5vh] block tracking-[0.04em] text-brand-yellow", small ? "text-[2vw]" : "text-[2.7vw]")}>
        {today ? fmtMinutes(Math.max(1, minutesUntil(start, now))) : "MÂINE"}
      </span>
    </div>
  );
}

/** Cifrele 59…00, de sus în jos: banda pe care alunecă minutele și secundele. */
const STRIP = Array.from({ length: 60 }, (_, i) => two(59 - i));

/** O bandă de cifre care urcă un pas la fiecare `period / 60` secunde. */
function DigitStrip({ period, phase }: { period: number; phase: number }) {
  return (
    <span className="tv-cd-win">
      <span className="tv-cd-strip" style={{ animationDuration: `${period}s`, animationDelay: `-${phase}s` }}>
        {STRIP.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </span>
    </span>
  );
}

type Phases = { minutes: number; seconds: number; hours: number } | "done";

/**
 * Cronometru până la momentul dat. Minutele și secundele nu sunt rescrise din
 * JavaScript în fiecare secundă (pe cutiile slabe timerele întârzie și cifrele
 * săreau): sunt două benzi de cifre mișcate de o animație CSS cu pași, pe care
 * o rulează placa video. JavaScript doar le potrivește faza la pornire și le
 * repornește la schimbarea orei sau la final.
 */
function Countdown({ until, now, className }: { until: Date; now: Date; className?: string }) {
  const target = until.getTime();
  // la hidratare: textul static, calculat cu ora serverului
  const [initial] = useState(() => fmtCountdown(target - now.getTime()));
  const [phases, setPhases] = useState<Phases | null>(null);
  const [epoch, setEpoch] = useState(0);
  const clockOffset = useTvClockOffset();

  useEffect(() => {
    const rem = (target - tvNowMs()) / 1000;
    if (rem <= 0) {
      setPhases("done");
      return;
    }
    setPhases({
      hours: Math.floor(rem / 3600),
      minutes: 3600 - (rem % 3600),
      seconds: 60 - (rem % 60),
    });
    // repornește la schimbarea orei (când dispare/scade „1:”) sau la final
    const id = window.setTimeout(() => setEpoch((e) => e + 1), (rem % 3600 || 3600) * 1000 + 30);
    return () => window.clearTimeout(id);
  }, [target, epoch, clockOffset]);

  if (phases === null) return <span className={className}>{initial}</span>;
  if (phases === "done") return <span className={className}>00:00</span>;
  return (
    <span key={epoch} className={className}>
      {/* toate bucățile (ora, „:”, benzile) sunt cutii de câte 1em, așezate pe
          același rând: pe cutii, textul simplu stătea pe linia de bază, iar
          benzile mai sus, și cifrele nu se aliniau cu „:” */}
      <span className="tv-cd">
        {phases.hours > 0 ? <span className="tv-cd-win">{`${phases.hours}:`}</span> : null}
        <DigitStrip period={3600} phase={phases.minutes} />
        <span className="tv-cd-win">:</span>
        <DigitStrip period={60} phase={phases.seconds} />
      </span>
    </span>
  );
}

/* -------------------------- televizorul sălii -------------------------- */

type HallView = {
  hall: Hall;
  direction: Direction;
  featured?: DisplayScreening;
  list: DisplayScreening[];
  now: Date;
  date: Date;
  isTomorrow: boolean;
  sound: boolean;
  quality: number;
  debug: boolean;
  theme?: DisplayTheme;
};

/** Tapetul de sezon de pe indicatorul sălii, în culoarea sălii (de Halloween, cu dovleci). */
const hallTexture = (slug: string, now: Date, theme?: DisplayTheme): CSSProperties =>
  theme === "craciun"
    ? christmasHallTexture(slug, christmasLook(now))
    : theme === "halloween" && (slug === "rosie" || slug === "albastra")
    ? { backgroundImage: `url("/teme/halloween/sala-${slug}.webp")`, backgroundSize: "52vw 52vw", backgroundRepeat: "repeat" }
    : {};

/** Rândul se așază dinspre partea în care arată săgeata. */
const rowOf = (direction: Direction): CSSProperties => ({
  flexDirection: direction === "left" ? "row" : "row-reverse",
});

/** Săgeata indicatorului: trei unghiuri care se aprind pe rând, în direcția de mers. */
function Arrow({ direction, height }: { direction: Direction; height: number }) {
  return (
    <svg
      viewBox="0 0 150 80"
      className={cn("shrink-0", direction === "right" && "tv-flip")}
      style={{ height: `${height}vh`, width: `${(height * 150) / 80}vh` }}
      fill="none"
      stroke="currentColor"
      strokeWidth="16"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline className="tv-chev" points="44,10 14,40 44,70" />
      <polyline className="tv-chev" points="90,10 60,40 90,70" />
      <polyline className="tv-chev" points="136,10 106,40 136,70" />
    </svg>
  );
}

/** Trailerul filmului din prim-plan, fără nimic scris de YouTube peste el. */
function Trailer({
  screening,
  sound,
  quality,
  debug,
}: {
  screening?: DisplayScreening;
  sound: boolean;
  quality: number;
  debug: boolean;
}) {
  if (!screening) {
    return (
      <div className="tv-layer flex items-center justify-center bg-black">
        <p className="ticket text-[2.6vw] tracking-[0.2em] text-brand-yellow">MULȚUMIM CĂ AȚI VENIT</p>
      </div>
    );
  }
  return (
    <TvTrailer
      fileUrl={screening.movie.trailerFileUrl}
      fileKey={screening.movie.trailerFileKey}
      videoId={youtubeId(screening.movie.trailerUrl)}
      stillUrl={screening.movie.backdropUrl ?? screening.movie.posterUrl}
      sound={sound}
      quality={quality}
      debug={debug}
    />
  );
}

/** Eticheta de stare a filmului din prim-plan: „rulează acum” sau „urmează”. */
function NowLabel({ running, className }: { running: boolean; className?: string }) {
  return (
    <span className={cn("ticket flex items-center gap-[0.5vw] leading-none tracking-[0.2em] text-brand-yellow", className)}>
      {running ? <span className="tv-live size-[0.7vw] rounded-full bg-brand-yellow" /> : null}
      {running ? "RULEAZĂ ACUM" : "URMEAZĂ"}
    </span>
  );
}

/** Dreapta filmului din prim-plan: cât mai e din el, sau ora la care începe. */
function NowTime({ screening: s, now, big }: { screening: DisplayScreening; now: Date; big: string }) {
  if (statusOf(s, now) === "running") {
    return <Countdown until={endOf(s)} now={now} className={cn("tv-countdown ticket tabular-nums leading-none tracking-[0.06em] text-white", big)} />;
  }
  return (
    <span className="block text-right leading-none">
      <span className={cn("poster-type block leading-none", big)}>{formatTime(startOf(s))}</span>
      <span className="ticket tv-muted mt-[0.8vh] block text-[1.2vw] tracking-[0.18em]">
        {isToday(startOf(s), now) ? `ÎNCEPE ÎN ${fmtMinutes(Math.max(1, minutesUntil(startOf(s), now)))}` : "MÂINE"}
      </span>
    </span>
  );
}

/** Programul sălii, pe rânduri: ora, titlul și, pentru ce urmează, în cât timp. */
function ScheduleRows({ list, now, date, isTomorrow }: Pick<HallView, "list" | "now" | "date" | "isTomorrow">) {
  return (
    <section className="flex min-h-0 flex-col">
      <p className="ticket tv-muted text-[1.2vw] leading-none tracking-[0.22em]">
        {isTomorrow ? "PROGRAM MÂINE · " : "PROGRAM · "}
        {dateLabel(date)}
      </p>
      {list.length === 0 ? (
        <p className="display tv-muted mt-[3vh] text-[1.8vw]">Nicio proiecție programată.</p>
      ) : (
        <ul className="mt-[1.5vh] flex min-h-0 flex-1 flex-col justify-around">
          {list.map((s) => {
            const status = statusOf(s, now);
            return (
              <li
                key={s.id}
                className={cn(
                  "flex items-center gap-[1.2vw] rounded-[0.8vw] px-[1vw] py-[1.4vh]",
                  status === "running" && "tv-row-now",
                )}
              >
                <span className="poster-type shrink-0 text-[3vw] leading-none">{formatTime(startOf(s))}</span>
                <span className="min-w-0 flex-1">
                  <span className="display line-clamp-2 block text-[1.6vw] leading-tight text-white">{s.movie.title}</span>
                  <span className="tv-muted mt-[0.4vh] block text-[0.95vw]">{metaOf(s)}</span>
                </span>
                {status === "running" ? (
                  <span className="ticket flex shrink-0 items-center gap-[0.4vw] text-[1.1vw] tracking-[0.18em] text-brand-yellow">
                    <span className="tv-live size-[0.55vw] rounded-full bg-brand-yellow" />
                    RULEAZĂ
                  </span>
                ) : status === "upcoming" ? (
                  <span className="ticket shrink-0 text-right leading-none">
                    <span className="tv-dim block text-[0.8vw] tracking-[0.18em]">ÎNCEPE ÎN</span>
                    <span className="mt-[0.5vh] block text-[1.5vw] tracking-[0.06em] text-brand-yellow">
                      {isToday(startOf(s), now) ? fmtMinutes(Math.max(1, minutesUntil(startOf(s), now))) : "MÂINE"}
                    </span>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Titlul și starea filmului din prim-plan, sub trailer. */
function NowInfo({ screening, now }: { screening?: DisplayScreening; now: Date }) {
  if (!screening) return null;
  return (
    <div className="mt-[2.2vh] flex items-end justify-between gap-[2vw]">
      <div className="min-w-0">
        <NowLabel running={statusOf(screening, now) === "running"} className="text-[1.3vw]" />
        <h2 className="display mt-[0.8vh] line-clamp-1 text-[3vw] leading-tight text-white">{screening.movie.title}</h2>
        <p className="tv-muted mt-[0.4vh] text-[1.15vw]">{metaOf(screening)}</p>
      </div>
      <div className="shrink-0">
        <NowTime screening={screening} now={now} big="text-[4.6vw]" />
      </div>
    </div>
  );
}

/**
 * Modelul 1 — „bandă sus”: un panou lat, în culoarea sălii, cu săgeata și
 * numele sălii uriașe (ca un indicator de aeroport); dedesubt trailerul și
 * programul sălii.
 */
function HallBand({ hall, direction, featured, list, now, date, isTomorrow, sound, quality, debug }: HallView) {
  return (
    <div className="tv-canva flex h-full w-full flex-col">
      <header
        className="flex shrink-0 items-center justify-between px-[2.2vw] text-white"
        style={{ ...rowOf(direction), height: "17vh", backgroundColor: hall.colorHex }}
      >
        <div className="flex items-center gap-[2vw]" style={rowOf(direction)}>
          <Arrow direction={direction} height={10} />
          <h1 className="ticket text-[7.4vw] leading-none tracking-[0.12em]">{hall.name.toUpperCase()}</h1>
        </div>
        <p className="poster-type text-[5vw] leading-none" aria-label="Ora curentă">
          {formatTime(now)}
        </p>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-[60fr_40fr] gap-[2vw] px-[2vw] py-[2.5vh]">
        <section className="flex min-h-0 flex-col">
          <div className="tv-video-space overflow-hidden rounded-[1vw] bg-black shadow-[0_3vh_6vh_-2vh_rgba(0,0,0,0.8)]">
            <Trailer screening={featured} sound={sound} quality={quality} debug={debug} />
          </div>
          <NowInfo screening={featured} now={now} />
        </section>
        <ScheduleRows list={list} now={now} date={date} isTomorrow={isTomorrow} />
      </main>
    </div>
  );
}

/**
 * Modelul 2 — „coloană”: o coloană în culoarea sălii pe partea în care e
 * sala, cu săgeata sus, numele pe verticală și ceasul jos; restul ecranului
 * e al trailerului și al programului.
 */
function HallColumn({ hall, direction, featured, list, now, date, isTomorrow, sound, quality, debug }: HallView) {
  return (
    <div className="tv-canva flex h-full w-full" style={rowOf(direction)}>
      <aside
        className="flex shrink-0 flex-col items-center justify-between py-[4vh] text-white"
        style={{ width: "15vw", backgroundColor: hall.colorHex }}
      >
        <Arrow direction={direction} height={11} />
        {/* mărime în vh, pe un singur rând: și „SALA ALBASTRĂ” încape pe înălțime */}
        <h1
          className={cn(
            "ticket whitespace-nowrap text-[7.4vh] leading-none tracking-[0.14em]",
            direction === "left" ? "tv-vert-up" : "tv-vert",
          )}
        >
          {hall.name.toUpperCase()}
        </h1>
        <p className="poster-type text-[3.6vw] leading-none" aria-label="Ora curentă">
          {formatTime(now)}
        </p>
      </aside>

      <main className="grid min-h-0 flex-1 grid-cols-[62fr_38fr] gap-[1.8vw] px-[1.8vw] py-[3vh]">
        <section className="flex min-h-0 flex-col justify-center">
          <div className="tv-video-space overflow-hidden rounded-[1vw] bg-black shadow-[0_3vh_6vh_-2vh_rgba(0,0,0,0.8)]">
            <Trailer screening={featured} sound={sound} quality={quality} debug={debug} />
          </div>
          <NowInfo screening={featured} now={now} />
        </section>
        <ScheduleRows list={list} now={now} date={date} isTomorrow={isTomorrow} />
      </main>
    </div>
  );
}

/**
 * Modelul 3 — „trailer pe tot ecranul”: clipul umple televizorul; jos, peste
 * un degradeu, indicatorul sălii, filmul care rulează și ce urmează.
 */
function HallFullscreen({ hall, direction, featured, list, now, sound, quality, debug, theme }: HallView) {
  const upcoming = list.filter((s) => statusOf(s, now) === "upcoming" && s.id !== featured?.id).slice(0, 3);
  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      <Trailer screening={featured} sound={sound} quality={quality} debug={debug} />
      <span className="tv-top-shade" aria-hidden="true" />
      <span className="tv-bottom-shade" aria-hidden="true" />
      {theme === "halloween" ? <HalloweenFrame /> : null}
      {theme === "craciun" ? <ChristmasFrame look={christmasLook(now)} /> : null}

      <p
        className="poster-type absolute top-[3vh] text-[4.4vw] leading-none"
        style={direction === "left" ? { right: "2.5vw" } : { left: "2.5vw" }}
        aria-label="Ora curentă"
      >
        {formatTime(now)}
      </p>

      <div className="absolute bottom-0 left-0 w-full px-[2.5vw] pb-[4vh]">
        <div className="flex items-end justify-between gap-[2.5vw]" style={rowOf(direction)}>
          <div
            className="flex shrink-0 items-center gap-[1.6vw] rounded-[1.4vw] px-[2vw] py-[2vh] text-white shadow-[0_2vh_5vh_-1vh_rgba(0,0,0,0.8)]"
            style={{ ...rowOf(direction), backgroundColor: hall.colorHex, ...hallTexture(hall.slug, now, theme) }}
          >
            <Arrow direction={direction} height={9} />
            <h1 className="ticket text-[6vw] leading-none tracking-[0.12em]">{hall.name.toUpperCase()}</h1>
          </div>

          {featured ? (
            <div className={cn("min-w-0 flex-1", direction === "left" ? "text-right" : "text-left")}>
              <NowLabel
                running={statusOf(featured, now) === "running"}
                className={cn("text-[1.4vw]", direction === "left" && "justify-end")}
              />
              {/* titlurile lungi („Frumoasa și Bestia: Crăciunul fermecat”) se scriu mai mic, pe două rânduri, nu tăiate */}
              <h2
                className={cn(
                  "display mt-[0.8vh] text-white",
                  featured.movie.title.length > 16 ? "line-clamp-2 text-[2.6vw] leading-[1.1]" : "line-clamp-1 text-[3.6vw] leading-tight",
                )}
              >
                {featured.movie.title}
              </h2>
              {/* de Crăciun, ghirlanda de jos trece pe aici: rândul stă pe fond închis, ca să se citească */}
              <div
                className={cn(
                  "mt-[0.8vh] flex items-end gap-[1.6vw]",
                  direction === "left" && "justify-end",
                  theme === "craciun" && "w-fit rounded-[1vw] bg-[#101014] px-[1.2vw] py-[1vh]",
                  theme === "craciun" && direction === "left" && "ml-auto",
                )}
              >
                <p className="tv-muted text-[1.2vw]">{metaOf(featured)}</p>
                <NowTime screening={featured} now={now} big="text-[3.6vw]" />
              </div>
            </div>
          ) : null}
        </div>

        {upcoming.length ? (
          // filmele rămân în ordinea orelor; doar rândul se aliniază pe partea săgeții
          <ul className={cn("mt-[2.5vh] flex items-center gap-[1.2vw]", direction === "right" && "justify-end")}>
            <li
              className={cn(
                "ticket tv-muted text-[1.1vw] tracking-[0.22em]",
                theme === "craciun" && "rounded-full bg-[#101014] px-[1.2vw] py-[0.9vh]",
              )}
            >
              URMEAZĂ
            </li>
            {upcoming.map((s) => (
              <li
                key={s.id}
                className="flex items-center gap-[0.8vw] rounded-full bg-[#101014] px-[1.2vw] py-[0.9vh] shadow-[0_1vh_3vh_-1vh_rgba(0,0,0,0.8)]"
              >
                <span className="poster-type text-[1.8vw] leading-none">{formatTime(startOf(s))}</span>
                <span className="display text-[1.2vw] leading-none text-white">{s.movie.title}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
