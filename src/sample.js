export function createSampleProject() {
  const rail5 = id("rail");
  const rail12 = id("rail");
  const railNeg12 = id("rail");
  const aif = id("block");
  const ldo = id("reg");
  const attiny = id("load");
  const dac = id("load");
  const tl074Pos = id("load");
  const tl074Neg = id("load");
  const fet1 = id("load");
  const fet2 = id("load");

  return {
    version: 1,
    name: "Untitled Power Tree",
    settings: {
      displayMode: "power",
      unitMode: "both",
    },
    roots: [rail5, rail12, railNeg12],
    nodes: [
      {
        id: rail5,
        type: "rail",
        name: "5V",
        voltage: "5V",
        x: 80,
        y: 90,
      },
      {
        id: rail12,
        type: "rail",
        name: "+12V",
        voltage: "+12V",
        x: 80,
        y: 430,
      },
      {
        id: railNeg12,
        type: "rail",
        name: "-12V",
        voltage: "-12V",
        x: 80,
        y: 620,
      },
      {
        id: aif,
        type: "block",
        parentId: rail5,
        name: "AIF",
        quantity: 8,
        supplyRailIds: [rail12, railNeg12],
        x: 360,
        y: 110,
      },
      {
        id: ldo,
        type: "regulator",
        parentId: aif,
        name: "LP38691DTX-3.3_NOPB",
        manufacturer: "Texas Instruments",
        partNumber: "LP38691DTX-3.3/NOPB",
        outputVoltage: "3.3V",
        efficiency: 90,
        quantity: 1,
        x: 800,
        y: 110,
      },
      {
        id: attiny,
        type: "load",
        parentId: ldo,
        name: "ATTINY402-SSN",
        manufacturer: "Microchip",
        partNumber: "ATTINY402-SSN",
        voltage: "",
        powerEntry: "4mA",
        dissipationEntry: "13.2mW",
        quantity: 1,
        x: 1160,
        y: 75,
      },
      {
        id: dac,
        type: "load",
        parentId: ldo,
        name: "DAC6578",
        manufacturer: "Texas Instruments",
        partNumber: "DAC6578",
        voltage: "",
        powerEntry: "1.2mA",
        dissipationEntry: "4mW",
        quantity: 1,
        x: 1160,
        y: 165,
      },
      {
        id: tl074Pos,
        type: "load",
        parentId: aif,
        name: "TL074ACDR +12V",
        manufacturer: "Texas Instruments",
        partNumber: "TL074ACDR",
        supplyRailId: rail12,
        voltage: "",
        powerEntry: "2.8mA",
        dissipationEntry: "17mW",
        quantity: 1,
        x: 800,
        y: 250,
      },
      {
        id: tl074Neg,
        type: "load",
        parentId: aif,
        name: "TL074ACDR -12V",
        manufacturer: "Texas Instruments",
        partNumber: "TL074ACDR",
        supplyRailId: railNeg12,
        voltage: "",
        powerEntry: "2.8mA",
        dissipationEntry: "17mW",
        quantity: 1,
        x: 800,
        y: 340,
      },
      {
        id: fet1,
        type: "load",
        parentId: rail5,
        name: "Faztek FZ2812-1204",
        manufacturer: "Faztek",
        partNumber: "FZ2812-1204",
        voltage: "",
        powerEntry: "0.35A",
        dissipationEntry: "0W",
        quantity: 1,
        x: 360,
        y: 470,
      },
      {
        id: fet2,
        type: "load",
        parentId: rail5,
        name: "Faztek FZ2812-1204",
        manufacturer: "Faztek",
        partNumber: "FZ2812-1204",
        voltage: "",
        powerEntry: "0.35A",
        dissipationEntry: "0W",
        quantity: 7,
        x: 360,
        y: 580,
      },
    ],
  };
}

function id(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}
