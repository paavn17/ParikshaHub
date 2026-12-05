export type CentreShift = {
  id: number;
  district: number;
  centreName: string;
  shift: number;
  capacity: number;
  groundFloorSeats: number;
  scribeCapacity: number;
};

export type AllocationCandidate = {
  accountId: string;
  firstDistrict: number;
  secondDistrict: number;
  thirdDistrict: number;
  needsGroundFloor: boolean;
  needsScribe: boolean;
};

export type SeatAssignment = {
  accountId: string;
  centreShiftId: number;
  seatNumber: number;
  groundFloor: boolean;
  usesScribe: boolean;
};

type Inventory = CentreShift & { groundFloorUsed: number; standardUsed: number; scribesUsed: number };
type Pool = { shifts: Inventory[]; next: number[] };

function createPool(shifts: Inventory[] = []): Pool {
  return { shifts, next: [0, 0, 0, 0] };
}

function takeSeat(pool: Pool, candidate: AllocationCandidate): SeatAssignment | undefined {
  const { needsGroundFloor, needsScribe } = candidate;
  const kind = (needsGroundFloor ? 2 : 0) + (needsScribe ? 1 : 0);

  // Each cursor skips shifts that have permanently run out of a required resource.
  for (let index = pool.next[kind]; index < pool.shifts.length; index++) {
    const shift = pool.shifts[index];
    const floorAvailable = needsGroundFloor ? shift.groundFloorUsed < shift.groundFloorSeats
      : shift.standardUsed < shift.capacity - shift.groundFloorSeats;
    if (!floorAvailable || (needsScribe && shift.scribesUsed >= shift.scribeCapacity)) continue;

    pool.next[kind] = index;
    const seatNumber = needsGroundFloor ? ++shift.groundFloorUsed : shift.groundFloorSeats + ++shift.standardUsed;
    if (needsScribe) shift.scribesUsed++;
    return {
      accountId: candidate.accountId,
      centreShiftId: shift.id,
      seatNumber,
      groundFloor: needsGroundFloor,
      usesScribe: needsScribe,
    };
  }

  pool.next[kind] = pool.shifts.length;
  return undefined;
}

const preferences = ["firstDistrict", "secondDistrict", "thirdDistrict"] as const;

// Candidates arrive ordered by the database's submission time and account ID.
export function allocateSeats(candidates: readonly AllocationCandidate[], centres: readonly CentreShift[]) {
  const inventory = [...centres].sort((left, right) => left.id - right.id)
    .map((shift) => ({ ...shift, groundFloorUsed: 0, standardUsed: 0, scribesUsed: 0 }));
  const allDistricts = createPool(inventory);
  const byDistrict = new Map<number, Pool>();
  for (const shift of inventory) {
    let pool = byDistrict.get(shift.district);
    if (!pool) {
      pool = createPool();
      byDistrict.set(shift.district, pool);
    }
    pool.shifts.push(shift);
  }

  const seats = new Array<SeatAssignment | undefined>(candidates.length);
  for (const preference of preferences) {
    for (let index = 0; index < candidates.length; index++) {
      if (seats[index]) continue;
      const candidate = candidates[index];
      const district = byDistrict.get(candidate[preference]);
      if (district) seats[index] = takeSeat(district, candidate);
    }
  }

  const assignments: SeatAssignment[] = [];
  let unassigned = 0;
  for (let index = 0; index < candidates.length; index++) {
    const seat = seats[index] ?? takeSeat(allDistricts, candidates[index]);
    if (seat) assignments.push(seat);
    else unassigned++;
  }
  return { assignments, unassigned };
}

export function demoCentreShifts(): CentreShift[] {
  return Array.from({ length: 450 * 3 }, (_, index) => {
    const centre = Math.floor(index / 3);
    return {
      id: index + 1,
      centreName: `Centre ${String(centre + 1).padStart(3, "0")}`,
      district: Math.floor(centre / 15) + 1,
      shift: index % 3 + 1,
      capacity: 800,
      groundFloorSeats: 120,
      scribeCapacity: 60,
    };
  });
}
