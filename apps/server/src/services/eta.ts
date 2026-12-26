import type { OrderStatus } from '../db/schema.js';
import { config } from '../config.js';

const EARTH_RADIUS_KM = 6371;
const TRAVEL_SPEED_KMH = 20;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function calculateTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): number {
  const km = haversineKm(userLat, userLng, restLat, restLng);
  return Math.max(1, Math.ceil((km / TRAVEL_SPEED_KMH) * 60));
}

export function calculateEtaMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number,
  maxPrepMinutes: number
): number {
  return maxPrepMinutes + calculateTravelMinutes(userLat, userLng, restLat, restLng);
}

function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr ?? 0);
  const m = Number(mStr ?? 0);
  return h * 60 + m;
}

let openingHoursOffsetMs = 0;

/**
 * Lets the in-process eval runner check opening hours at a fixed time of day, so results do not
 * depend on when it is started. Everything else (expiry, tracking) keeps using the real clock.
 */
export function setOpeningHoursOffsetForEvals(offsetMs: number): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Opening hours cannot be shifted in production.');
  }
  openingHoursOffsetMs = offsetMs;
}

/**
 * Checks whether a restaurant is open in IST (Asia/Kolkata) at the given instant.
 */
export function isRestaurantOpen(opensAt: string, closesAt: string, now: Date = new Date()): boolean {
  if (opensAt === '00:00' && closesAt === '23:59') return true;
  if (opensAt === closesAt) return false;

  // Convert UTC timestamp to IST (UTC + 330 minutes)
  const istMs = now.getTime() + openingHoursOffsetMs + 330 * 60 * 1000;
  const istDate = new Date(istMs);
  const currentMins = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();

  const openMins = parseMinutes(opensAt);
  const closeMins = parseMinutes(closesAt);

  if (openMins < closeMins) {
    return currentMins >= openMins && currentMins < closeMins;
  }
  // Wraps past midnight (e.g. 22:00 - 03:00)
  return currentMins >= openMins || currentMins < closeMins;
}

export interface OrderStageEvent {
  status: OrderStatus;
  at: string;
  reached: boolean;
}

export function computeSimulatedOrderState(
  placedAt: Date,
  etaMinutes: number,
  persistedStatus: OrderStatus,
  cancelledAt: Date | null,
  now: Date = new Date(),
  simSpeed: number = config.SIM_SPEED
): {
  status: OrderStatus;
  elapsedMinutes: number;
  remainingMinutes: number;
  progressPercent: number;
  history: OrderStageEvent[];
} {
  if (persistedStatus === 'CANCELLED' || cancelledAt) {
    const cancelTime = (cancelledAt ?? now).toISOString();
    return {
      status: 'CANCELLED',
      elapsedMinutes: 0,
      remainingMinutes: 0,
      progressPercent: 0,
      history: [
        { status: 'PLACED', at: placedAt.toISOString(), reached: true },
        { status: 'CANCELLED', at: cancelTime, reached: true },
      ],
    };
  }

  const realElapsedMs = Math.max(0, now.getTime() - placedAt.getTime());
  const simElapsedMinutes = (realElapsedMs / 60000) * simSpeed;
  const safeEta = Math.max(1, etaMinutes);
  const share = simElapsedMinutes / safeEta;

  let status: OrderStatus;
  if (share < 0.05) {
    status = 'PLACED';
  } else if (share < 0.15) {
    status = 'ACCEPTED';
  } else if (share < 0.6) {
    status = 'PREPARING';
  } else if (share < 1.0) {
    status = 'OUT_FOR_DELIVERY';
  } else {
    status = 'DELIVERED';
  }

  const thresholds: Array<{ status: OrderStatus; share: number }> = [
    { status: 'PLACED', share: 0 },
    { status: 'ACCEPTED', share: 0.05 },
    { status: 'PREPARING', share: 0.15 },
    { status: 'OUT_FOR_DELIVERY', share: 0.6 },
    { status: 'DELIVERED', share: 1.0 },
  ];

  const history: OrderStageEvent[] = thresholds.map((t) => {
    const stageMs = placedAt.getTime() + ((t.share * safeEta) / simSpeed) * 60000;
    return {
      status: t.status,
      at: new Date(stageMs).toISOString(),
      reached: share >= t.share,
    };
  });

  const remainingMinutes =
    status === 'DELIVERED' ? 0 : Math.max(1, Math.ceil(safeEta - simElapsedMinutes));
  const progressPercent = Math.min(100, Math.round(share * 100));

  return {
    status,
    elapsedMinutes: Number(simElapsedMinutes.toFixed(1)),
    remainingMinutes,
    progressPercent,
    history,
  };
}
