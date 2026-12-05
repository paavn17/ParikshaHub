import assert from "node:assert/strict";
import { allocateSeats, demoCentreShifts } from "../dist/seat-allocation.js";

const centre = (id, district) => ({
  id, district, centreName: `Centre ${id}`, shift: 1, capacity: 1, groundFloorSeats: 0, scribeCapacity: 0,
});
const candidate = (id, firstDistrict, secondDistrict, thirdDistrict) => ({
  accountId: id, firstDistrict, secondDistrict, thirdDistrict, needsGroundFloor: false, needsScribe: false,
});

const priority = allocateSeats([
  candidate("first", 1, 2, 3),
  candidate("second", 1, 2, 3),
  candidate("third", 2, 1, 3),
], [centre(3, 3), centre(1, 1), centre(2, 2)]);
assert.deepEqual(priority.assignments.map((seat) => seat.centreShiftId), [1, 3, 2]);

const fallback = allocateSeats([candidate("fallback", 1, 2, 3)], [centre(4, 4)]);
assert.equal(fallback.assignments[0].centreShiftId, 4);
const shortage = allocateSeats([
  { ...candidate("needs-access", 1, 2, 3), needsGroundFloor: true, needsScribe: true },
], [centre(1, 1)]);
assert.equal(shortage.unassigned, 1);
assert.equal(shortage.assignments.length, 0);

const total = 900_000;
const candidates = Array.from({ length: total }, (_, index) => {
  const group = Math.floor(index / 30);
  return {
    accountId: String(index),
    firstDistrict: index % 30 + 1,
    secondDistrict: (index + 1) % 30 + 1,
    thirdDistrict: (index + 2) % 30 + 1,
    needsGroundFloor: group % 10 === 0,
    needsScribe: group % 20 === 0 || group % 30 === 1,
  };
});
const centres = demoCentreShifts();
const result = allocateSeats(candidates, centres);
assert.equal(result.unassigned, 0);
assert.equal(result.assignments.length, total);

const inventory = new Map(centres.map((shift) => [
  shift.id, { shift, used: new Uint8Array(shift.capacity + 1), scribes: 0 },
]));
for (let index = 0; index < total; index++) {
  const person = candidates[index];
  const seat = result.assignments[index];
  const slot = inventory.get(seat.centreShiftId);
  assert.equal(seat.accountId, person.accountId);
  assert.ok(seat.seatNumber >= 1 && seat.seatNumber <= slot.shift.capacity);
  assert.equal(slot.used[seat.seatNumber], 0, "A physical seat cannot be shared");
  slot.used[seat.seatNumber] = 1;
  assert.equal(seat.groundFloor, person.needsGroundFloor);
  assert.equal(seat.groundFloor, seat.seatNumber <= slot.shift.groundFloorSeats);
  assert.equal(seat.usesScribe, person.needsScribe);
  if (seat.usesScribe) assert.ok(++slot.scribes <= slot.shift.scribeCapacity);
}

const rerun = allocateSeats(candidates, [...centres].reverse());
assert.equal(rerun.unassigned, 0);
assert.deepEqual(rerun.assignments, result.assignments);
console.log("Allocation passed for 900,000 candidates with identical seats on rerun.");
