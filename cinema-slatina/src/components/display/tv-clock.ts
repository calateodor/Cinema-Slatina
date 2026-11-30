import { useSyncExternalStore } from "react";

/**
 * Ceasul televizoarelor, după ora serverului, nu după ceasul cutiei. Cutiile
 * TV pot avea ora greșită (fuse orar setat prost, sincronizare oprită): pe 20
 * octombrie 2026 cutia de la casierie era cu o oră în urmă, deci și ceasul și
 * „Începe în” de pe ecran. Aici ținem diferența dintre server și cutie și o
 * adunăm la `Date.now()` peste tot unde ecranul are nevoie de ora curentă.
 */

/** La cât timp reîntrebăm serverul (ceasul cutiei poate și să o ia razna). */
const SYNC_MS = 10 * 60_000;
/** Răspunsurile mai lente de atât nu dau o oră destul de precisă (vezi syncOnce). */
const MAX_ROUND_TRIP_MS = 5_000;
/**
 * Până la primul răspuns precis reîncercăm des, de cel mult atâtea ori (apoi
 * din 10 în 10 minute): pe 30 noiembrie 2026, după o reîncărcare, cutia a
 * răspuns prea încet, ora serverului a fost ignorată și televizoarele sălilor
 * au mers 10 minute după ceasul lor (cu ore în urmă și altă zi), deci scriau
 * „Mulțumim că ați venit”. Cost: cel mult 10 cereri în plus la o pornire.
 */
const RETRY_MS = 30_000;
const MAX_RETRIES = 10;
/** Sub atâta diferență nu mutăm ceasul (evităm să sară cifrele degeaba). */
const MIN_CHANGE_MS = 2_000;

let offset = 0;
/** Am primit deja o oră precisă de la server. */
let synced = false;
const listeners = new Set<() => void>();

/** Ora curentă corectată, în milisecunde. */
export function tvNowMs(): number {
  return Date.now() + offset;
}

/** Ora curentă corectată. */
export function tvNow(): Date {
  return new Date(tvNowMs());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Diferența curentă server − cutie; componentele se redesenează când se schimbă. */
export function useTvClockOffset(): number {
  return useSyncExternalStore(subscribe, () => offset, () => 0);
}

function syncOnce(): Promise<void> {
  const sent = Date.now();
  return fetch("/api/ora", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((data: { t?: number } | null) => {
      const received = Date.now();
      const roundTrip = received - sent;
      if (typeof data?.t !== "number") return;
      // ora serverului corespunde mijlocului drumului dus-întors
      const next = data.t - (sent + received) / 2;
      // un răspuns lent greșește cu cel mult jumătate din drum; îl folosim doar
      // când ceasul cutiei e greșit cu mai mult de atât (minute, ore, altă zi)
      if (roundTrip > MAX_ROUND_TRIP_MS && Math.abs(next - offset) < roundTrip) return;
      if (roundTrip <= MAX_ROUND_TRIP_MS) synced = true;
      if (Math.abs(next - offset) < MIN_CHANGE_MS) return;
      offset = next;
      listeners.forEach((l) => l());
    })
    // fără internet păstrăm ultima diferență cunoscută
    .catch(() => {});
}

/** Pornește sincronizarea cu serverul; întoarce funcția care o oprește. */
export function syncTvClock(): () => void {
  let stopped = false;
  let retries = 0;
  let timer: number | undefined;
  const loop = () => {
    syncOnce().finally(() => {
      if (stopped) return;
      const soon = !synced && retries < MAX_RETRIES;
      if (soon) retries++;
      timer = window.setTimeout(loop, soon ? RETRY_MS : SYNC_MS);
    });
  };
  loop();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}
