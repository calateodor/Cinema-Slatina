/* eslint-disable @next/next/no-img-element -- imagini mici, fixe, fără optimizare */

import type { CSSProperties } from "react";

/**
 * Tema de Crăciun a televizoarelor (cerută de Teo pe 30 noiembrie 2026): trei
 * înfățișări care se schimbă din oră în oră, după ceasul televizorului:
 * - „verde”: brad, globuri și funde;
 * - „iarna”: albastru de noapte, țurțuri și ninsoare;
 * - „turta”: vișiniu, turtă dulce și acadele.
 *
 * Imaginile (generate cu AI, decupate pe transparent) stau în
 * public/teme/craciun, toate împreună ~300 KB. Serverul le dă cu cache de un
 * an (vezi next.config.ts), deci fiecare cutie le descarcă o singură dată;
 * schimbarea din oră în oră se face pe cutie și nu cere nimic de la server.
 * Dacă se schimbă o imagine, i se schimbă și numele, altfel cutiile o țin pe
 * cea veche. Tot ce se mișcă e doar `transform`, pe care îl face placa video.
 */

export type ChristmasLook = "verde" | "iarna" | "turta";
const LOOKS: ChristmasLook[] = ["verde", "iarna", "turta"];
const DIR = "/teme/craciun";

/** Înfățișarea din ora asta; ora întreagă e aceeași oriunde, deci și pe cutie. */
export function christmasLook(now: Date): ChristmasLook {
  return LOOKS[Math.floor(now.getTime() / 3_600_000) % LOOKS.length];
}

/** Ninsoarea: un singur strat de fulgi (cutiile sunt slabe și redau și trailerul). */
function Snow() {
  return (
    <div className="tv-layer pointer-events-none z-30" aria-hidden="true">
      <span className="tv-snow" />
    </div>
  );
}

/** Pe casierie: podoabele care coboară pe fir (ca păianjenii de Halloween) și, iarna, ninsoarea. */
export function ChristmasHanging({ look }: { look: ChristmasLook }) {
  const src = `${DIR}/${look}-agatate.webp`;
  return (
    <>
      {look === "iarna" ? <Snow /> : null}
      <div className="tv-layer pointer-events-none z-30" aria-hidden="true">
        <img src={src} alt="" className="tv-spider tv-spider-left" />
        <img src={src} alt="" className="tv-spider tv-spider-right" />
      </div>
    </>
  );
}

/** Pe televizoarele sălilor: ghirlanda sus și jos (iarna doar țurțurii sus, plus ninsoare). */
export function ChristmasFrame({ look }: { look: ChristmasLook }) {
  // „-2”: varianta reparată a țurțurilor (prima avea găuri în zăpadă, la îmbinare)
  const file = look === "iarna" ? "iarna-ghirlanda-2" : `${look}-ghirlanda`;
  const garland: CSSProperties = { backgroundImage: `url("${DIR}/${file}.webp")` };
  return (
    <>
      {look === "iarna" ? <Snow /> : null}
      <div className="tv-layer pointer-events-none" aria-hidden="true">
        <span className={`tv-xm-edge tv-xm-top tv-xm-${look}`} style={garland} />
        {look === "iarna" ? null : <span className={`tv-xm-edge tv-xm-bottom tv-xm-${look}`} style={garland} />}
      </div>
    </>
  );
}

/** Indicatorul sălii poartă tapetul înfățișării, în culoarea sălii. */
export function christmasHallTexture(slug: string, look: ChristmasLook): CSSProperties {
  if (slug !== "rosie" && slug !== "albastra") return {};
  return {
    backgroundImage: `url("${DIR}/${look}-sala-${slug}.webp")`,
    backgroundSize: "30vw 30vw",
    backgroundRepeat: "repeat",
  };
}
