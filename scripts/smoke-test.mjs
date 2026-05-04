import assert from "node:assert/strict";
import { calculateProject } from "../src/calc.js";
import { createSampleProject } from "../src/sample.js";
import { parseElectricalEntry, parseVoltageEntry } from "../src/units.js";

assert.deepEqual(parseElectricalEntry("1mA", 5), {
  ok: true,
  kind: "current",
  value: 0.001,
  amps: 0.001,
  watts: 0.005,
});

assert.equal(parseElectricalEntry(".01a", 12).watts, 0.12);
assert.equal(parseElectricalEntry("50w", 5).amps, 10);
assert.equal(parseVoltageEntry("-12V").value, -12);
assert.equal(parseVoltageEntry("+3.3").value, 3.3);

const project = createSampleProject();
const calc = calculateProject(project);
const fiveVoltRail = project.nodes.find((node) => node.type === "rail" && node.name === "5V");
const twelveVoltRail = project.nodes.find((node) => node.type === "rail" && node.name === "+12V");
const negTwelveVoltRail = project.nodes.find((node) => node.type === "rail" && node.name === "-12V");
const aifBlock = project.nodes.find((node) => node.type === "block" && node.name === "AIF");

assert.ok(fiveVoltRail);
assert.ok(twelveVoltRail);
assert.ok(negTwelveVoltRail);
assert.ok(aifBlock);
assert.ok(calc.results[fiveVoltRail.id].inputPowerW > 0);
assert.ok(calc.results[twelveVoltRail.id].inputPowerW > 0);
assert.ok(calc.results[negTwelveVoltRail.id].inputPowerW > 0);
assert.deepEqual(calc.results[aifBlock.id].voltages, [5, 12, -12]);
assert.equal(calc.results[aifBlock.id].supplySections.length, 3);
const aifSectionsByRail = Object.fromEntries(calc.results[aifBlock.id].supplySections.map((section) => [section.railId, section]));
assert.ok(nearlyEqual(aifSectionsByRail[fiveVoltRail.id].inputPowerW, 0.15253333333333333));
assert.ok(nearlyEqual(aifSectionsByRail[fiveVoltRail.id].subtreeDissipationW, 0.15285333333333334));
assert.ok(nearlyEqual(aifSectionsByRail[twelveVoltRail.id].inputPowerW, 0.2688));
assert.ok(nearlyEqual(aifSectionsByRail[twelveVoltRail.id].subtreeDissipationW, 0.136));
assert.ok(nearlyEqual(aifSectionsByRail[negTwelveVoltRail.id].inputPowerW, 0.2688));
assert.ok(nearlyEqual(aifSectionsByRail[negTwelveVoltRail.id].subtreeDissipationW, 0.136));
assert.ok(calc.totals.inputPowerW > calc.results[fiveVoltRail.id].inputPowerW / 2);
assert.equal(calc.errors.length, 0);

const regulatorProject = {
  version: 1,
  name: "Regulator formula",
  settings: { displayMode: "power", unitMode: "watts" },
  roots: ["rail"],
  nodes: [
    { id: "rail", type: "rail", name: "10V", voltage: "10V" },
    { id: "reg", type: "regulator", parentId: "rail", name: "Regulator", outputVoltage: "5V", efficiency: 80, quantity: 1 },
    { id: "load", type: "load", parentId: "reg", name: "Load", voltage: "", powerEntry: "8W", dissipationEntry: "0W", quantity: 1 },
  ],
};
const regulatorCalc = calculateProject(regulatorProject);
assert.equal(regulatorCalc.results.reg.outputPowerW, 8);
assert.equal(regulatorCalc.results.reg.inputPowerW, 10);
assert.equal(regulatorCalc.results.reg.selfDissipationW, 2);
assert.equal(regulatorCalc.results.load.voltage, 5);
assert.equal(regulatorCalc.errors.length, 0);

const regulatorBlockProject = {
  version: 1,
  name: "Regulator downstream block",
  settings: { displayMode: "power", unitMode: "watts" },
  roots: ["rail"],
  nodes: [
    { id: "rail", type: "rail", name: "12V", voltage: "12V" },
    { id: "reg", type: "regulator", parentId: "rail", name: "Buck", outputVoltage: "3.3V", efficiency: 80, quantity: 1 },
    { id: "block", type: "block", parentId: "reg", name: "Digital section", quantity: 1, supplyRailIds: [] },
    { id: "load", type: "load", parentId: "block", name: "MCU", voltage: "", powerEntry: "10mA", dissipationEntry: "1mW", quantity: 1 },
  ],
};
const regulatorBlockCalc = calculateProject(regulatorBlockProject);
const regulatorBlockSection = regulatorBlockCalc.results.block.supplySections[0];
assert.deepEqual(regulatorBlockCalc.results.block.voltages, [3.3]);
assert.equal(regulatorBlockSection.railId, "reg");
assert.ok(nearlyEqual(regulatorBlockSection.inputPowerW, 0.033));
assert.ok(nearlyEqual(regulatorBlockSection.inputCurrentA, 0.01));
assert.ok(nearlyEqual(regulatorBlockCalc.results.reg.outputPowerW, 0.033));
assert.ok(nearlyEqual(regulatorBlockCalc.results.reg.inputPowerW, 0.04125));
assert.ok(nearlyEqual(regulatorBlockCalc.results.rail.subtreeDissipationW, 0.00925));
assert.equal(regulatorBlockCalc.errors.length, 0);

const nestedRegulatorProject = {
  version: 1,
  name: "Regulator downstream regulator",
  settings: { displayMode: "power", unitMode: "watts" },
  roots: ["rail"],
  nodes: [
    { id: "rail", type: "rail", name: "24V", voltage: "24V" },
    { id: "buck", type: "regulator", parentId: "rail", name: "Buck", outputVoltage: "12V", efficiency: 80, quantity: 1 },
    { id: "ldo", type: "regulator", parentId: "buck", name: "LDO", outputVoltage: "5V", efficiency: 50, quantity: 1 },
    { id: "load", type: "load", parentId: "ldo", name: "Sensor", voltage: "", powerEntry: "100mA", dissipationEntry: "0W", quantity: 1 },
  ],
};
const nestedRegulatorCalc = calculateProject(nestedRegulatorProject);
assert.deepEqual(nestedRegulatorCalc.results.ldo.voltages, [12]);
assert.equal(nestedRegulatorCalc.results.load.voltage, 5);
assert.ok(nearlyEqual(nestedRegulatorCalc.results.ldo.outputPowerW, 0.5));
assert.ok(nearlyEqual(nestedRegulatorCalc.results.ldo.inputPowerW, 1));
assert.ok(nearlyEqual(nestedRegulatorCalc.results.buck.outputPowerW, 1));
assert.ok(nearlyEqual(nestedRegulatorCalc.results.buck.inputPowerW, 1.25));
assert.equal(nestedRegulatorCalc.errors.length, 0);

console.log("Smoke checks passed");

function nearlyEqual(actual, expected, epsilon = 1e-9) {
  return Math.abs(actual - expected) < epsilon;
}
