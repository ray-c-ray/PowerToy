const PREFIXES = {
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  "µ": 1e-6,
  m: 1e-3,
  "": 1,
  k: 1e3,
};

const DECIMAL = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";

export function parseVoltageEntry(input) {
  const text = String(input || "").trim();
  const match = text.match(new RegExp(`^(${DECIMAL})\\s*v?$`, "i"));
  if (!match) {
    return { ok: false, value: 0, message: "Use a voltage like 5V, +12V, -12V, or 3.3" };
  }
  return { ok: true, value: Number(match[1]) };
}

export function parseElectricalEntry(input, voltage) {
  const text = String(input || "").trim();
  if (!text) {
    return { ok: true, kind: "power", value: 0, amps: 0, watts: 0 };
  }

  const compact = text.replace(/\s+/g, "").toLowerCase();
  const match = compact.match(new RegExp(`^(${DECIMAL})(p|n|u|µ|m|k)?(amps?|a|watts?|w)$`, "i"));
  if (!match) {
    return { ok: false, kind: "power", value: 0, amps: 0, watts: 0, message: "Use current or power, for example 1mA, .01a, 2amp, 50w, 250mW" };
  }

  const scalar = Number(match[1]) * PREFIXES[(match[2] || "").toLowerCase()];
  const unit = match[3].toLowerCase();
  const volts = Math.abs(Number(voltage || 0));

  if (unit.startsWith("a")) {
    return {
      ok: true,
      kind: "current",
      value: scalar,
      amps: scalar,
      watts: scalar * volts,
    };
  }

  return {
    ok: true,
    kind: "power",
    value: scalar,
    amps: volts > 0 ? scalar / volts : 0,
    watts: scalar,
  };
}

export function parseWattsEntry(input) {
  const parsed = parseElectricalEntry(input, 1);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.kind !== "power") {
    return {
      ok: false,
      kind: "power",
      value: 0,
      amps: 0,
      watts: 0,
      message: "Use watts for dissipation, for example 100mW or 0.5W",
    };
  }
  return parsed;
}

export function formatWatts(value) {
  return formatScaled(value, [
    ["kW", 1e3],
    ["W", 1],
    ["mW", 1e-3],
    ["uW", 1e-6],
  ]);
}

export function formatAmps(value) {
  return formatScaled(value, [
    ["kA", 1e3],
    ["A", 1],
    ["mA", 1e-3],
    ["uA", 1e-6],
  ]);
}

export function formatVoltage(value) {
  if (!Number.isFinite(value)) {
    return "0V";
  }
  return `${roundTo(value, 4)}V`;
}

export function formatDemand(powerW, currentA, unitMode = "both") {
  if (unitMode === "watts") {
    return formatWatts(powerW);
  }
  if (unitMode === "amps") {
    return formatAmps(currentA);
  }
  return `${formatAmps(currentA)} / ${formatWatts(powerW)}`;
}

function formatScaled(value, units) {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(Number(value || 0));
  if (abs === 0) {
    return `0 ${units[1][0]}`;
  }

  const unit = units.find(([, scale]) => abs >= scale) || units[units.length - 1];
  return `${sign}${roundTo(abs / unit[1], 4)} ${unit[0]}`;
}

function roundTo(value, significant) {
  if (!Number.isFinite(value) || value === 0) {
    return "0";
  }
  return Number(value.toPrecision(significant)).toString();
}
