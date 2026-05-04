import { parseElectricalEntry, parseVoltageEntry, parseWattsEntry } from "./units.js";

export function calculateProject(project) {
  const nodes = new Map(project.nodes.map((node) => [node.id, node]));
  const childrenByParent = new Map();
  const results = {};
  const errors = [];
  const railInfoById = new Map();
  const sourceInputTotals = new Map();
  const railHeatTotals = new Map();

  for (const node of project.nodes) {
    if (!node.parentId) {
      continue;
    }
    if (!childrenByParent.has(node.parentId)) {
      childrenByParent.set(node.parentId, []);
    }
    childrenByParent.get(node.parentId).push(node);
  }

  for (const node of project.nodes) {
    if (node.type !== "rail") {
      continue;
    }
    const parsedVoltage = parseVoltageEntry(node.voltage);
    if (!parsedVoltage.ok) {
      errors.push({ nodeId: node.id, field: "voltage", message: parsedVoltage.message });
    }
    railInfoById.set(node.id, {
      sourceId: node.id,
      supplyRailId: node.id,
      name: node.name || "Rail",
      voltage: parsedVoltage.ok ? parsedVoltage.value : 0,
    });
  }

  for (const rootId of project.roots || []) {
    const root = nodes.get(rootId);
    if (root?.type === "rail") {
      const context = railInfoById.get(root.id) || { sourceId: root.id, supplyRailId: root.id, voltage: 0 };
      computeChildren(root.id, context, new Map([[root.id, context]]), 1);
    }
  }

  for (const rootId of project.roots || []) {
    const root = nodes.get(rootId);
    if (root?.type !== "rail") {
      continue;
    }
    const context = railInfoById.get(root.id) || { sourceId: root.id, supplyRailId: root.id, voltage: 0 };
    const demand = sourceInputTotals.get(root.id) || emptyDemand();
    const heat = railHeatTotals.get(root.id) || 0;

    store(root, {
      voltage: context.voltage,
      voltages: [context.voltage],
      effectiveQuantity: 1,
      inputPowerW: demand.inputPowerW,
      inputCurrentA: demand.inputCurrentA,
      outputPowerW: demand.inputPowerW,
      outputCurrentA: demand.inputCurrentA,
      selfDissipationW: 0,
      subtreeDissipationW: heat,
      sourceDemands: { [root.id]: demand },
      supplyDissipations: { [root.id]: heat },
      supplySections: [
        {
          railId: root.id,
          name: root.name || "Rail",
          voltage: context.voltage,
          inputPowerW: demand.inputPowerW,
          inputCurrentA: demand.inputCurrentA,
          subtreeDissipationW: heat,
        },
      ],
    });
  }

  const rootResults = (project.roots || []).map((id) => results[id]).filter(Boolean);
  const totals = sumResults(rootResults);
  return { results, errors, totals, childrenByParent };

  function computeNode(node, context, scope, multiplier) {
    const inputContext = resolveInputContext(node, context, scope);

    if (node.type === "load") {
      const ownVoltage = resolveLoadVoltage(node, inputContext.voltage);
      const quantity = positiveNumber(node.quantity, 1);
      const effectiveQuantity = multiplier * quantity;
      const parsedPower = parseElectricalEntry(node.powerEntry, ownVoltage);
      const parsedDissipation = parseWattsEntry(node.dissipationEntry);

      if (!parsedPower.ok) {
        errors.push({ nodeId: node.id, field: "powerEntry", message: parsedPower.message });
      }
      if (!parsedDissipation.ok) {
        errors.push({ nodeId: node.id, field: "dissipationEntry", message: parsedDissipation.message });
      }

      const inputPowerW = (parsedPower.ok ? parsedPower.watts : 0) * effectiveQuantity;
      const inputCurrentA = currentFor(inputPowerW, inputContext.voltage || ownVoltage);
      const selfDissipationW = (parsedDissipation.ok ? parsedDissipation.watts : 0) * effectiveQuantity;
      const sourceDemands = {};
      const supplyDissipations = {};
      addDemand(sourceDemands, inputContext.sourceId, inputPowerW, inputContext.voltage || ownVoltage);
      addHeat(supplyDissipations, inputContext.supplyRailId, selfDissipationW);
      addSourceInput(inputContext.sourceId, inputPowerW, inputContext.voltage || ownVoltage);
      addRailHeat(inputContext.supplyRailId, selfDissipationW);

      return store(node, {
        voltage: ownVoltage,
        voltages: [ownVoltage],
        effectiveQuantity,
        inputPowerW,
        inputCurrentA,
        outputPowerW: inputPowerW,
        outputCurrentA: currentFor(inputPowerW, ownVoltage),
        selfDissipationW,
        subtreeDissipationW: selfDissipationW,
        sourceDemands,
        supplyDissipations,
      });
    }

    if (node.type === "block") {
      const quantity = positiveNumber(node.quantity, 1);
      const effectiveQuantity = multiplier * quantity;
      const blockScope = scopeForBlock(node, inputContext, scope);
      const childResults = computeChildren(node.id, inputContext, blockScope, effectiveQuantity);
      const sourceDemands = mergeSourceDemands(childResults);
      const supplyDissipations = mergeSupplyDissipations(childResults);
      const inputDemand = totalDemand(sourceDemands);
      const selfDissipationW = 0;
      const subtreeDissipationW = childResults.reduce((sum, result) => sum + result.subtreeDissipationW, 0);
      const supplySections = blockSupplySections(node, inputContext, sourceDemands, supplyDissipations);
      const voltages = supplySections.map((section) => section.voltage);

      return store(node, {
        voltage: inputContext.voltage,
        voltages,
        effectiveQuantity,
        inputPowerW: inputDemand.inputPowerW,
        inputCurrentA: inputDemand.inputCurrentA,
        outputPowerW: inputDemand.inputPowerW,
        outputCurrentA: inputDemand.inputCurrentA,
        selfDissipationW,
        subtreeDissipationW,
        sourceDemands,
        supplyDissipations,
        supplySections,
      });
    }

    if (node.type === "regulator") {
      const quantity = positiveNumber(node.quantity, 1);
      const effectiveQuantity = multiplier * quantity;
      const parsedOutputVoltage = parseVoltageEntry(node.outputVoltage);
      if (!parsedOutputVoltage.ok) {
        errors.push({ nodeId: node.id, field: "outputVoltage", message: parsedOutputVoltage.message });
      }

      const outputVoltage = parsedOutputVoltage.ok ? parsedOutputVoltage.value : 0;
      const outputContext = { sourceId: node.id, supplyRailId: node.id, voltage: outputVoltage };
      railInfoById.set(node.id, {
        sourceId: node.id,
        supplyRailId: node.id,
        name: `${node.name || "Regulator"} output`,
        voltage: outputVoltage,
      });
      const outputScope = new Map(scope);
      outputScope.set(node.id, outputContext);
      const childResults = computeChildren(node.id, outputContext, outputScope, effectiveQuantity);
      const outputDemand = demandForSource(childResults, node.id);
      const outputPowerW = outputDemand.inputPowerW;
      const outputCurrentA = currentFor(outputPowerW, outputVoltage);
      const inputPowerW = regulatorInputPower(node, outputPowerW);
      const selfDissipationW = inputPowerW - outputPowerW;
      const inputCurrentA = currentFor(inputPowerW, inputContext.voltage);
      const subtreeDissipationW = selfDissipationW + childResults.reduce((sum, result) => sum + result.subtreeDissipationW, 0);
      const sourceDemands = mergeSourceDemands(childResults, node.id);
      const supplyDissipations = mergeSupplyDissipations(childResults);
      addDemand(sourceDemands, inputContext.sourceId, inputPowerW, inputContext.voltage);
      addHeat(supplyDissipations, inputContext.supplyRailId, subtreeDissipationW);
      addSourceInput(inputContext.sourceId, inputPowerW, inputContext.voltage);
      addRailHeat(inputContext.supplyRailId, subtreeDissipationW);

      return store(node, {
        voltage: inputContext.voltage,
        voltages: [inputContext.voltage],
        outputVoltage,
        effectiveQuantity,
        inputPowerW,
        inputCurrentA,
        outputPowerW,
        outputCurrentA,
        selfDissipationW,
        subtreeDissipationW,
        sourceDemands,
        supplyDissipations,
      });
    }

    return store(node, {
      voltage: inputContext.voltage,
      voltages: [inputContext.voltage],
      effectiveQuantity: multiplier,
      inputPowerW: 0,
      inputCurrentA: 0,
      outputPowerW: 0,
      outputCurrentA: 0,
      selfDissipationW: 0,
      subtreeDissipationW: 0,
      sourceDemands: {},
      supplyDissipations: {},
    });
  }

  function computeChildren(parentId, context, scope, multiplier) {
    return (childrenByParent.get(parentId) || []).map((child) => computeNode(child, context, scope, multiplier));
  }

  function store(node, result) {
    results[node.id] = { nodeId: node.id, type: node.type, ...result };
    return results[node.id];
  }

  function resolveInputContext(node, context, scope) {
    const supplyRailId = String(node.supplyRailId || "").trim();
    if (!supplyRailId) {
      return context;
    }

    const supplyContext = scope.get(supplyRailId);
    if (supplyContext) {
      return supplyContext;
    }

    errors.push({
      nodeId: node.id,
      field: "supply",
      message: railInfoById.has(supplyRailId) ? "Add this supply to the parent block supplies first" : "Choose an existing supply",
    });
    return context;
  }

  function scopeForBlock(node, context, scope) {
    const nextScope = new Map(scope);
    for (const railId of node.supplyRailIds || []) {
      const railContext = railInfoById.get(railId);
      if (railContext) {
        nextScope.set(railId, railContext);
      }
    }
    if (context.supplyRailId && railInfoById.has(context.supplyRailId)) {
      nextScope.set(context.supplyRailId, railInfoById.get(context.supplyRailId));
    }
    return nextScope;
  }

  function blockSupplySections(node, context, sourceDemands, supplyDissipations) {
    const railIds = uniqueValues([context.supplyRailId, ...(node.supplyRailIds || [])]);
    return railIds.map((railId) => {
      const railContext = railInfoById.get(railId);
      const demand = sourceDemands[railId] || emptyDemand();
      return {
        railId,
        name: railContext?.name || "Rail",
        voltage: railContext?.voltage ?? 0,
        inputPowerW: demand.inputPowerW,
        inputCurrentA: demand.inputCurrentA,
        subtreeDissipationW: supplyDissipations[railId] || 0,
      };
    });
  }

  function resolveLoadVoltage(node, contextVoltage) {
    if (!String(node.voltage || "").trim()) {
      return contextVoltage;
    }
    const parsed = parseVoltageEntry(node.voltage);
    if (!parsed.ok) {
      errors.push({ nodeId: node.id, field: "voltage", message: parsed.message });
      return contextVoltage;
    }
    return parsed.value;
  }

  function regulatorInputPower(node, outputPowerW) {
    const efficiency = positiveNumber(node.efficiency, 90);
    const boundedEfficiency = Math.min(Math.max(efficiency, 0.1), 100);
    return outputPowerW / (boundedEfficiency / 100);
  }

  function addSourceInput(sourceId, powerW, voltage) {
    addDemandMapEntry(sourceInputTotals, sourceId, powerW, voltage);
  }

  function addRailHeat(railId, watts) {
    if (!railId) {
      return;
    }
    railHeatTotals.set(railId, (railHeatTotals.get(railId) || 0) + watts);
  }
}

function currentFor(powerW, voltage) {
  const volts = Math.abs(Number(voltage || 0));
  return volts > 0 ? powerW / volts : 0;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function emptyDemand() {
  return { inputPowerW: 0, inputCurrentA: 0 };
}

function addDemand(target, sourceId, powerW, voltage) {
  if (!sourceId) {
    return;
  }
  const existing = target[sourceId] || emptyDemand();
  target[sourceId] = {
    inputPowerW: existing.inputPowerW + powerW,
    inputCurrentA: existing.inputCurrentA + currentFor(powerW, voltage),
  };
}

function addDemandMapEntry(target, sourceId, powerW, voltage) {
  if (!sourceId) {
    return;
  }
  const existing = target.get(sourceId) || emptyDemand();
  target.set(sourceId, {
    inputPowerW: existing.inputPowerW + powerW,
    inputCurrentA: existing.inputCurrentA + currentFor(powerW, voltage),
  });
}

function addHeat(target, railId, watts) {
  if (!railId) {
    return;
  }
  target[railId] = (target[railId] || 0) + watts;
}

function mergeSourceDemands(results, excludedSourceId = null) {
  const merged = {};
  for (const result of results) {
    for (const [sourceId, demand] of Object.entries(result.sourceDemands || {})) {
      if (sourceId === excludedSourceId) {
        continue;
      }
      const existing = merged[sourceId] || emptyDemand();
      merged[sourceId] = {
        inputPowerW: existing.inputPowerW + demand.inputPowerW,
        inputCurrentA: existing.inputCurrentA + demand.inputCurrentA,
      };
    }
  }
  return merged;
}

function mergeSupplyDissipations(results) {
  const merged = {};
  for (const result of results) {
    for (const [railId, watts] of Object.entries(result.supplyDissipations || {})) {
      addHeat(merged, railId, watts);
    }
  }
  return merged;
}

function demandForSource(results, sourceId) {
  return results.reduce((sum, result) => {
    const demand = result.sourceDemands?.[sourceId] || emptyDemand();
    return {
      inputPowerW: sum.inputPowerW + demand.inputPowerW,
      inputCurrentA: sum.inputCurrentA + demand.inputCurrentA,
    };
  }, emptyDemand());
}

function totalDemand(sourceDemands) {
  return Object.values(sourceDemands || {}).reduce(
    (sum, demand) => ({
      inputPowerW: sum.inputPowerW + demand.inputPowerW,
      inputCurrentA: sum.inputCurrentA + demand.inputCurrentA,
    }),
    emptyDemand(),
  );
}

function uniqueValues(values) {
  const seen = new Set();
  const unique = [];
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    unique.push(value);
  }
  return unique;
}

function sumResults(results) {
  return results.reduce(
    (sum, result) => ({
      inputPowerW: sum.inputPowerW + result.inputPowerW,
      inputCurrentA: sum.inputCurrentA + result.inputCurrentA,
      subtreeDissipationW: sum.subtreeDissipationW + result.subtreeDissipationW,
    }),
    { inputPowerW: 0, inputCurrentA: 0, subtreeDissipationW: 0 },
  );
}
