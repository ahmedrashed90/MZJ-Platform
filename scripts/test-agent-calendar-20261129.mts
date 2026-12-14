import assert from "node:assert/strict";
import { campaignEnd, deliveryDates, deliveryForIdea, fundingDates, najiDates, nextDeliverySlot, publishWindow, weekday } from "../server/agent/_agent-calendar.ts";

// Reference: month 2 of 2027
const d2 = deliveryDates(2027, 2);
assert.deepEqual(d2.sales, ["2027-01-31", "2027-02-02", "2027-02-04"]);
assert.deepEqual(d2.brand, ["2027-02-07", "2027-02-09", "2027-02-11"]);
assert.deepEqual(d2.specs, ["2027-02-14", "2027-02-16", "2027-02-18"]);
assert.deepEqual(d2.website, ["2027-02-21", "2027-02-23", "2027-02-25"]);
assert.deepEqual(publishWindow(2027, 2), { start: "2027-02-04", end: "2027-03-08", days: 33 });
assert.deepEqual(fundingDates(2027, 2), { sales: "2027-02-15", brand: "2027-02-20", specs: "2027-02-25", website: "2027-03-05" });
assert.equal(campaignEnd(2027, 2), "2027-03-20");
// Month 3 = reference + 28 days
const d3 = deliveryDates(2027, 3);
assert.deepEqual(d3.sales, ["2027-02-28", "2027-03-02", "2027-03-04"]);
assert.deepEqual(d3.brand, ["2027-03-07", "2027-03-09", "2027-03-11"]);
assert.deepEqual(d3.specs, ["2027-03-14", "2027-03-16", "2027-03-18"]);
assert.deepEqual(d3.website, ["2027-03-21", "2027-03-23", "2027-03-25"]);
assert.deepEqual(publishWindow(2027, 3), { start: "2027-03-04", end: "2027-04-05", days: 33 });
assert.deepEqual(fundingDates(2027, 3), { sales: "2027-03-15", brand: "2027-03-20", specs: "2027-03-25", website: "2027-04-05" });
assert.equal(campaignEnd(2027, 3), "2027-04-20");
// Month 4 windows
assert.deepEqual(publishWindow(2027, 4), { start: "2027-04-04", end: "2027-05-06", days: 33 });
assert.deepEqual(fundingDates(2027, 4), { sales: "2027-04-15", brand: "2027-04-20", specs: "2027-04-25", website: "2027-05-05" });
// December rolls into next year
assert.equal(campaignEnd(2026, 12), "2027-01-20");
assert.equal(fundingDates(2026, 12).website, "2027-01-05");
// Every delivery date is Sun/Tue/Thu for a spread of months
for (let m = 1; m <= 12; m++) for (const dates of Object.values(deliveryDates(2027, m))) for (const d of dates) assert.ok([0, 2, 4].includes(weekday(d)), `${d} not Sun/Tue/Thu`);
// 3 ideas share a date
assert.equal(deliveryForIdea(2027, 2, "sales", 1), "2027-01-31");
assert.equal(deliveryForIdea(2027, 2, "sales", 3), "2027-01-31");
assert.equal(deliveryForIdea(2027, 2, "sales", 4), "2027-02-02");
assert.equal(deliveryForIdea(2027, 2, "website", 9), "2027-02-25");
// Naji: day after day, skipping Friday (2027-01-10 is Sunday; 01-15 is Friday)
const naji = najiDates("2027-01-10", 10);
assert.equal(naji[0], "2027-01-10"); assert.equal(naji[9], "2027-01-20");
assert.ok(!naji.some((d) => weekday(d) === 5));
// Starting on a Friday jumps to Saturday
assert.equal(najiDates("2027-01-15", 1)[0], "2027-01-16");
assert.equal(nextDeliverySlot("2027-01-05"), "2027-01-05"); // Tuesday
assert.equal(nextDeliverySlot("2027-01-06"), "2027-01-07"); // Wed → Thu
assert.equal(nextDeliverySlot("2027-01-08"), "2027-01-10"); // Fri → Sun
console.log("agent calendar tests passed");
