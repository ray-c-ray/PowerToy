import { calculateProject } from "./calc.js";
import { createSampleProject } from "./sample.js";
import { formatAmps, formatDemand, formatVoltage, formatWatts } from "./units.js";

const STORAGE_KEY = "powertoy.project.v1";
const NODE_WIDTH = 196;
const NODE_HEIGHT = 74;
const BLOCK_WIDTH = 236;
const BLOCK_HEADER_HEIGHT = 52;
const BLOCK_SECTION_HEIGHT = 54;
const RAIL_WIDTH = 148;
const RAIL_HEIGHT = 92;
const H_STEP = 440;
const V_STEP = 118;
const DEFAULT_CONNECTOR_SEGMENT = 48;
const REGULATOR_DOWNSTREAM_SEGMENT = 48;
const BLOCK_DOWNSTREAM_SEGMENT = 176;
const BLOCK_DOWNSTREAM_STAGGER = 22;
const MIN_CANVAS_ZOOM = 0.45;
const MAX_CANVAS_ZOOM = 1.8;
const ZOOM_BUTTON_FACTOR = 1.15;
const LINE_STYLE_COLORS = [
  { value: "red", label: "Red", stroke: "#d12f2f" },
  { value: "black", label: "Black", stroke: "#111617" },
  { value: "orange", label: "Orange", stroke: "#f26a00" },
  { value: "green", label: "Green", stroke: "#17803d" },
];
const LINE_STYLE_THICKNESSES = [
  { value: "thin", label: "Thin", width: 1.8 },
  { value: "thick", label: "Thick", width: 3.2 },
];
const LINE_STYLE_PATTERNS = [
  { value: "solid", label: "Solid", dasharray: "" },
  { value: "dashed", label: "Dashed", dasharray: "8 6" },
];
const DEFAULT_LINE_STYLES = [
  { color: "red", thickness: "thin", pattern: "solid" },
  { color: "black", thickness: "thin", pattern: "dashed" },
  { color: "orange", thickness: "thick", pattern: "solid" },
  { color: "green", thickness: "thick", pattern: "dashed" },
  { color: "red", thickness: "thick", pattern: "dashed" },
  { color: "black", thickness: "thick", pattern: "solid" },
  { color: "orange", thickness: "thin", pattern: "dashed" },
  { color: "green", thickness: "thin", pattern: "solid" },
];

const app = document.querySelector("#app");

const state = {
  project: loadProject(),
  selectedId: null,
  selectedIds: [],
  calc: null,
};

let drag = null;
let connectDrag = null;
let pendingFocus = null;
let pendingFocusRestore = null;
let suppressNextClick = false;
let deferredFieldRender = false;
let pendingCanvasScroll = null;

render();

app.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) {
    return;
  }
  commitActiveFieldBeforePointer(event);
}, { capture: true });

app.addEventListener("click", (event) => {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }

  const actionButton = event.target.closest("[data-action]");
  if (actionButton) {
    handleAction(actionButton.dataset.action);
    return;
  }

  const nodeElement = event.target.closest("[data-node-id]");
  if (nodeElement) {
    selectNodeFromEvent(nodeElement.dataset.nodeId, event);
    render();
    return;
  }

  if (event.target.closest(".canvas-wrap")) {
    clearSelection();
    render();
    return;
  }

  if (deferredFieldRender) {
    render();
  }
});

app.addEventListener("wheel", handleCanvasWheel, { passive: false });

app.addEventListener("change", async (event) => {
  const blockSupplyRailId = event.target.dataset.blockSupplyRailId;
  if (blockSupplyRailId) {
    updateBlockSupply(blockSupplyRailId, event.target.checked);
    return;
  }

  const field = event.target.dataset.field;
  if (field) {
    updateField(field, event.target.value);
    return;
  }

  if (event.target.matches("#json-loader")) {
    await loadJsonFile(event.target.files?.[0]);
    event.target.value = "";
  }
});

app.addEventListener("input", (event) => {
  if (event.target.dataset.projectName === "true") {
    state.project.name = event.target.value;
    persistProject();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    handleFieldTab(event);
    return;
  }
  handleKeyboardShortcut(event);
});

app.addEventListener("pointerdown", (event) => {
  const portElement = event.target.closest("[data-port-role]");
  if (portElement && event.button === 0) {
    startConnectionDrag(event, portElement);
    return;
  }

  const blockFrameElement = event.target.closest("[data-block-frame-id]");
  if (blockFrameElement && event.button === 0) {
    const block = getNode(blockFrameElement.dataset.blockFrameId);
    if (block?.type === "block") {
      const childMap = childrenMap();
      const ids = [block.id, ...descendantIds(block.id, childMap)];
      startBoxDrag(event, blockFrameElement, block.id, ids, [block.id]);
    }
    return;
  }

  const nodeElement = event.target.closest("[data-node-id]");
  if (!nodeElement || event.button !== 0) {
    return;
  }

  const node = getNode(nodeElement.dataset.nodeId);
  if (!node) {
    return;
  }

  event.preventDefault();
  const ids = dragSelectionIdsForNode(node.id, event);
  startBoxDrag(event, nodeElement, node.id, ids, ids);
});

function startBoxDrag(event, captureElement, primaryId, ids, selectionIds = ids) {
  event.preventDefault();
  drag = {
    id: primaryId,
    ids,
    selectionIds,
    origins: ids
      .map((id) => {
        const selectedNode = getNode(id);
        return selectedNode
          ? { id, x: Number(selectedNode.x || 0), y: Number(selectedNode.y || 0) }
          : null;
      })
      .filter(Boolean),
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    zoom: canvasZoom(),
    moved: false,
    selectionApplied: false,
  };
  try {
    captureElement.setPointerCapture(event.pointerId);
  } catch (error) {
    // Pointer capture helps keep drags intact, but app-level listeners still cover the gesture.
  }
}

app.addEventListener("pointermove", (event) => {
  if (connectDrag && connectDrag.pointerId === event.pointerId) {
    updateConnectionDrag(event);
    return;
  }

  if (!drag || drag.pointerId !== event.pointerId) {
    return;
  }

  const dx = Math.round((event.clientX - drag.startX) / drag.zoom);
  const dy = Math.round((event.clientY - drag.startY) / drag.zoom);
  if (Math.abs(dx) + Math.abs(dy) > 2) {
    drag.moved = true;
  }
  if (!drag.moved) {
    return;
  }

  if (!drag.origins.length) {
    return;
  }

  if (!drag.selectionApplied) {
    setSelectionIds(drag.selectionIds, drag.id);
    drag.selectionApplied = true;
  }

  const minX = Math.min(...drag.origins.map((origin) => origin.x));
  const minY = Math.min(...drag.origins.map((origin) => origin.y));
  const clampedDx = Math.max(24 - minX, dx);
  const clampedDy = Math.max(24 - minY, dy);

  for (const origin of drag.origins) {
    const node = getNode(origin.id);
    if (!node) {
      continue;
    }
    node.x = Math.round(origin.x + clampedDx);
    node.y = Math.round(origin.y + clampedDy);
  }
  persistProject();
  render();
});

app.addEventListener("pointerup", (event) => {
  if (connectDrag && connectDrag.pointerId === event.pointerId) {
    finishConnectionDrag(event);
    return;
  }

  if (!drag || drag.pointerId !== event.pointerId) {
    return;
  }
  if (drag.moved) {
    suppressNextClick = true;
  }
  drag = null;
});

app.addEventListener("pointercancel", (event) => {
  if (connectDrag && connectDrag.pointerId === event.pointerId) {
    cancelConnectionDrag();
  }
  if (drag && drag.pointerId === event.pointerId) {
    drag = null;
  }
});

function render() {
  const canvasScroll = pendingCanvasScroll || captureCanvasScroll();
  pendingCanvasScroll = null;
  deferredFieldRender = false;
  normalizeProject(state.project);
  normalizeSelection();
  state.calc = calculateProject(state.project);

  app.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">PT</div>
          <input class="project-name" value="${escapeAttribute(state.project.name || "Untitled Power Tree")}" data-project-name="true" aria-label="Project name" />
        </div>
        <div class="toolbar-group segmented" role="group" aria-label="Display mode">
          ${segmentButton("mode:power", "Power", state.project.settings.displayMode === "power")}
          ${segmentButton("mode:dissipation", "Heat", state.project.settings.displayMode === "dissipation")}
        </div>
        <div class="toolbar-group segmented" role="group" aria-label="Power units">
          ${segmentButton("units:watts", "W", state.project.settings.unitMode === "watts")}
          ${segmentButton("units:amps", "A", state.project.settings.unitMode === "amps")}
          ${segmentButton("units:both", "Both", state.project.settings.unitMode === "both")}
        </div>
        <div class="toolbar-group">
          ${toolbarButton("add-rail", "+ Rail", "Add top-level rail")}
          ${toolbarButton("add-load", "+ Load", "Add load")}
          ${toolbarButton("add-regulator", "+ Regulator", "Add regulator or converter")}
          ${toolbarButton("add-block", "+ Block", "Add repeated block")}
        </div>
        <div class="toolbar-group push">
          ${toolbarButton("neaten", "Neaten", "Auto-layout")}
          ${toolbarButton("save-json", "Save JSON", "Save project JSON")}
          ${toolbarButton("load-json", "Load JSON", "Load project JSON")}
          ${toolbarButton("reset-sample", "Sample", "Load sample project")}
        </div>
      </header>
      <main class="workspace">
        <section class="canvas-wrap" aria-label="Power tree canvas">
          <div class="canvas-scroll">
            ${renderCanvas()}
          </div>
          ${renderZoomControls()}
        </section>
        <aside class="inspector${isMultiSelection() ? " is-muted" : ""}" aria-label="Inspector">
          ${renderInspector()}
        </aside>
      </main>
      <input id="json-loader" class="hidden-input" type="file" accept="application/json,.json" />
    </div>
  `;

  restoreCanvasScroll(canvasScroll);
  schedulePendingFocusRestore();
}

function captureCanvasScroll() {
  const canvasScroll = app.querySelector(".canvas-scroll");
  if (!canvasScroll) {
    return null;
  }
  return {
    left: canvasScroll.scrollLeft,
    top: canvasScroll.scrollTop,
  };
}

function restoreCanvasScroll(scroll) {
  if (!scroll) {
    return;
  }
  const canvasScroll = app.querySelector(".canvas-scroll");
  if (!canvasScroll) {
    return;
  }
  canvasScroll.scrollLeft = scroll.left;
  canvasScroll.scrollTop = scroll.top;
}

function renderCanvas() {
  const size = canvasSize();
  const zoom = canvasZoom();
  const scaledWidth = Math.round(size.width * zoom);
  const scaledHeight = Math.round(size.height * zoom);
  return `
    <div class="canvas" style="width:${scaledWidth}px;height:${scaledHeight}px">
      <div class="canvas-content" style="width:${size.width}px;height:${size.height}px;transform:scale(${zoom})">
        <svg class="links" viewBox="0 0 ${size.width} ${size.height}" aria-hidden="true">
          ${renderBlockFrames()}
          ${renderConnectors()}
        </svg>
        ${state.project.nodes.map((node) => renderNode(node)).join("")}
      </div>
    </div>
  `;
}

function renderZoomControls() {
  const zoomPercent = Math.round(canvasZoom() * 100);
  return `
    <div class="zoom-controls" aria-label="Canvas zoom">
      ${toolbarButton("zoom-out", "-", "Zoom out")}
      <span>${escapeHtml(zoomPercent)}%</span>
      ${toolbarButton("zoom-in", "+", "Zoom in")}
    </div>
  `;
}

function renderNode(node) {
  const result = state.calc.results[node.id] || emptyResult(node.id);
  if (isSectionedBlock(node)) {
    return renderSectionedBlockNode(node, result);
  }

  const selected = isNodeSelected(node.id) ? " is-selected" : "";
  const error = hasNodeError(node.id) ? " has-error" : "";
  const size = nodeSize(node);
  const badge = node.quantity && Number(node.quantity) > 1 ? `<div class="node-badge">x${escapeHtml(node.quantity)}</div>` : "";
  const ports = renderConnectionPorts(node);

  return `
    <div class="tree-node node-${node.type}${selected}${error}" data-node-id="${escapeAttribute(node.id)}"
      style="left:${Number(node.x || 0)}px;top:${Number(node.y || 0)}px;width:${size.width}px;height:${size.height}px">
      <div class="node-kind">${escapeHtml(nodeKindLabel(node))}</div>
      <div class="node-title" title="${escapeAttribute(node.name || node.type)}">${escapeHtml(node.name || node.type)}</div>
      <div class="node-metric">${escapeHtml(nodeMetric(node, result))}</div>
      ${badge}
      ${ports}
    </div>
  `;
}

function renderSectionedBlockNode(node, result) {
  const selected = isNodeSelected(node.id) ? " is-selected" : "";
  const error = hasNodeError(node.id) ? " has-error" : "";
  const size = nodeSize(node);
  const quantity = Number(node.quantity || 1);
  const badge = quantity > 1 ? `<div class="sectioned-block-quantity">x${escapeHtml(quantity)}</div>` : "";
  const ports = renderConnectionPorts(node);

  return `
    <div class="tree-node node-block sectioned-block${selected}${error}" data-node-id="${escapeAttribute(node.id)}"
      style="left:${Number(node.x || 0)}px;top:${Number(node.y || 0)}px;width:${size.width}px;height:${size.height}px">
      <div class="sectioned-block-header">
        <div class="node-kind">${escapeHtml(nodeKindLabel(node))}</div>
        ${badge}
      </div>
      <div class="node-title" title="${escapeAttribute(node.name || node.type)}">${escapeHtml(node.name || node.type)}</div>
      <div class="block-voltage-sections" aria-label="Supply sections">
        ${blockSectionRows(node, result).map((section) => `
          <div class="block-voltage-section">
            <div class="block-voltage-name">${escapeHtml(section.voltageLabel)}</div>
            <div class="block-voltage-demand">${escapeHtml(section.metric)}</div>
          </div>
        `).join("")}
      </div>
      ${ports}
    </div>
  `;
}

function renderConnectionPorts(node) {
  const input = node.type !== "rail"
    ? `<button class="node-port node-port-input" data-port-role="in" data-port-node-id="${escapeAttribute(node.id)}" title="Connection input" aria-label="Connection input for ${escapeAttribute(node.name || node.type)}" tabindex="-1" type="button"></button>`
    : "";
  const output = canHaveChildren(node)
    ? `<button class="node-port node-port-output" data-port-role="out" data-port-node-id="${escapeAttribute(node.id)}" title="Connection output" aria-label="Connection output for ${escapeAttribute(node.name || node.type)}" tabindex="-1" type="button"></button>`
    : "";
  return `${input}${output}`;
}

function renderConnectors() {
  const labeledBlockOutputs = new Set();
  return connectorLinks()
    .map((link) => {
      const { parent, child: node } = link;
      const start = connectorAnchor(parent, "out", link.sourceId, node);
      const end = connectorAnchor(node, "in", link.sourceId, parent);
      const x1 = start.x;
      const y1 = start.y;
      const x2 = end.x;
      const y2 = end.y;
      const midX = connectorBendX(link, x1, x2);
      const path = `M ${x1} ${y1} H ${midX} V ${y2} H ${x2}`;
      const lineStyle = connectorLineStyle(link);
      const label = connectorLabel(link, labeledBlockOutputs);
      const labelWidth = connectorLabelWidth(label);
      const labelX = x1 + Math.max(6, (midX - x1 - labelWidth) / 2);
      const labelY = y1 - 8;
      return `
        <path class="link-path${link.extra ? " link-supply" : ""}" d="${path}" style="${escapeAttribute(lineStyle)}" />
        ${label ? `
          <rect class="link-label-bg" x="${labelX}" y="${labelY - 16}" width="${labelWidth}" height="20" rx="4" />
          <text class="link-label" x="${labelX + 8}" y="${labelY - 2}">${escapeHtml(label)}</text>
        ` : ""}
      `;
    })
    .join("");
}

function connectorLineStyle(link) {
  const source = supplySourceForId(connectorStyleSourceId(link));
  const style = normalizedLineStyle(source?.lineStyle);
  const color = lineStyleColor(style.color);
  const thickness = lineStyleThickness(style.thickness);
  const pattern = lineStylePattern(style.pattern);
  return [
    `stroke:${color.stroke}`,
    `stroke-width:${thickness.width}`,
    pattern.dasharray ? `stroke-dasharray:${pattern.dasharray}` : "stroke-dasharray:none",
  ].filter(Boolean).join(";");
}

function connectorStyleSourceId(link) {
  return link.parent.type === "block" ? blockOutputRailId(link) : link.sourceId;
}

function connectorBendX(link, x1, x2) {
  if (link.parent.type === "block") {
    return x1 + blockDownstreamSegment(link);
  }
  if (link.parent.type === "rail" || link.parent.type === "regulator") {
    return x1 + REGULATOR_DOWNSTREAM_SEGMENT;
  }
  return x1 + Math.max(DEFAULT_CONNECTOR_SEGMENT, (x2 - x1) / 2);
}

function blockDownstreamSegment(link) {
  const railIds = blockSupplyRailIds(link.parent);
  const railIndex = Math.max(0, railIds.indexOf(blockOutputRailId(link)));
  return BLOCK_DOWNSTREAM_SEGMENT + railIndex * BLOCK_DOWNSTREAM_STAGGER;
}

function connectorAnchor(node, side, sourceId, connectedNode) {
  const size = nodeSize(node);
  const x = Number(node.x || 0) + (side === "out" ? size.width : 0);
  let y = Number(node.y || 0) + size.height / 2;

  if (isSectionedBlock(node)) {
    const railId = side === "out" ? directChildSupplyRailId(connectedNode, node) : sourceId;
    y = blockSectionCenterY(node, railId);
  }

  return { x, y };
}

function connectorLabel(link, labeledBlockOutputs) {
  if (link.parent.type !== "block") {
    return "";
  }

  const railId = blockOutputRailId(link);
  const labelKey = `${link.parent.id}:${railId}`;
  if (labeledBlockOutputs.has(labelKey)) {
    return "";
  }

  labeledBlockOutputs.add(labelKey);
  return blockOutputPowerLabel(link.parent, railId);
}

function blockOutputRailId(link) {
  return isSectionedBlock(link.parent) ? directChildSupplyRailId(link.child, link.parent) : primarySupplyRailId(link.parent);
}

function blockOutputPowerLabel(block, railId) {
  const result = state.calc.results[block.id] || emptyResult(block.id);
  const section = sectionForRail(result, railId);
  const inputPowerW = section ? section.inputPowerW : result.inputPowerW;
  const inputCurrentA = section ? section.inputCurrentA : result.inputCurrentA;
  const divisor = Math.max(1, Number(result.effectiveQuantity || block.quantity || 1));
  return formatDemand(inputPowerW / divisor, inputCurrentA / divisor, state.project.settings.unitMode);
}

function connectorLabelWidth(label) {
  return Math.max(56, Math.min(176, label.length * 7.2 + 18));
}

function connectorLinks() {
  const links = state.project.nodes
    .filter((node) => node.parentId && getNode(node.parentId))
    .map((node) => {
      const parent = getNode(node.parentId);
      return {
        parent,
        child: node,
        sourceId: parent.id,
        forceSource: parent.type === "rail" && node.type === "block",
        extra: false,
      };
    });

  for (const node of state.project.nodes) {
    if (node.type !== "block") {
      continue;
    }
    for (const railId of node.supplyRailIds || []) {
      if (railId === node.parentId) {
        continue;
      }
      const supply = supplySourceForId(railId);
      if (!supply) {
        continue;
      }
      links.push({
        parent: supply,
        child: node,
        sourceId: supply.id,
        forceSource: true,
        extra: true,
      });
    }
  }

  return links;
}

function renderBlockFrames() {
  const childrenByParent = childrenMap();
  return state.project.nodes
    .filter((node) => node.type === "block" && (childrenByParent.get(node.id) || []).length)
    .map((node) => {
      const ids = [node.id, ...descendantIds(node.id, childrenByParent)];
      const bounds = boundsFor(ids);
      if (!bounds) {
        return "";
      }
      const x = bounds.x - 20;
      const y = bounds.y - 22;
      const width = bounds.width + 40;
      const height = bounds.height + 44;
      return `
        <rect class="block-frame-hit" data-block-frame-id="${escapeAttribute(node.id)}" x="${x}" y="${y}" width="${width}" height="${height}" rx="6" />
        <rect class="block-frame" x="${x}" y="${y}" width="${width}" height="${height}" rx="6" />
      `;
    })
    .join("");
}

function renderInspector() {
  if (isMultiSelection()) {
    const count = selectedNodeIds().length;
    return `
      <div class="panel-title">Multiple Selection</div>
      <div class="multi-selection-panel">
        <strong>${escapeHtml(count)} selected</strong>
      </div>
      ${renderProjectSummary()}
    `;
  }

  const node = getNode(state.selectedId);
  if (!node) {
    return `
      <div class="panel-title">Project</div>
      ${renderProjectSummary()}
    `;
  }

  const result = state.calc.results[node.id] || emptyResult(node.id);
  return `
    <div class="panel-title">${escapeHtml(nodeKindLabel(node))}</div>
    <div class="field-grid">
      ${textField("name", "Name", node.name || "")}
      ${node.type !== "rail" && node.type !== "block" ? textField("manufacturer", "Manufacturer", node.manufacturer || "") : ""}
      ${node.type !== "rail" && node.type !== "block" ? textField("partNumber", "P/N", node.partNumber || "") : ""}
      ${nodeFields(node)}
    </div>
    ${renderResultSummary(node, result)}
    ${renderNodeErrors(node.id)}
    <div class="inspector-actions">
      ${canHaveChildren(node) ? toolbarButton("add-load", "+ Load", "Add load here") : ""}
      ${canHaveChildren(node) ? toolbarButton("add-regulator", "+ Regulator", "Add regulator here") : ""}
      ${canHaveChildren(node) ? toolbarButton("add-block", "+ Block", "Add repeated block here") : ""}
      ${node.type === "block" && Number(node.quantity || 1) > 1 ? toolbarButton("make-unique", "Make unique", "Split one repeated block into an independent copy") : ""}
      ${toolbarButton("delete-node", "Delete", "Delete selected node")}
    </div>
    ${renderProjectSummary()}
    ${renderLineStyleSection(node)}
  `;
}

function nodeFields(node) {
  const supplyField = supplySelectField(node);

  if (node.type === "rail") {
    return textField("voltage", "Voltage", node.voltage || "");
  }

  if (node.type === "load") {
    return `
      ${supplyField}
      ${textField("voltage", "Voltage", node.voltage || "", "Rail")}
      ${textField("powerEntry", "Power", node.powerEntry || "")}
      ${textField("dissipationEntry", "Dissipation", node.dissipationEntry || "")}
      ${numberField("quantity", "Qty", node.quantity || 1)}
      ${textAreaField("notes", "Notes", node.notes || "")}
    `;
  }

  if (node.type === "regulator") {
    return `
      ${supplyField}
      ${textField("outputVoltage", "Output", node.outputVoltage || "")}
      ${numberField("efficiency", "Efficiency %", node.efficiency ?? 90)}
      ${numberField("quantity", "Qty", node.quantity || 1)}
      ${textAreaField("notes", "Notes", node.notes || "")}
    `;
  }

  if (node.type === "block") {
    return `
      ${supplyField}
      ${numberField("quantity", "Repeats", node.quantity || 1)}
      ${blockSupplyFields(node)}
      ${textAreaField("notes", "Notes", node.notes || "")}
    `;
  }

  return "";
}

function renderLineStyleSection(node) {
  if (node.type !== "rail" && node.type !== "regulator") {
    return "";
  }

  return `
    <div class="inspector-line-style">
      <div class="panel-subtitle">Line</div>
      <div class="field-grid">
        ${lineStyleFields(node)}
      </div>
    </div>
  `;
}

function renderResultSummary(node, result) {
  const hasBlockSections = node.type === "block" && (result.supplySections || []).length > 1;
  const rows = [
    ...(hasBlockSections ? [] : [{ label: "Voltage", valueHtml: escapeHtml(formatResultVoltage(result)) }]),
    { label: "Input", valueHtml: escapeHtml(formatDemand(result.inputPowerW, result.inputCurrentA, state.project.settings.unitMode)) },
  ];

  if (node.type === "regulator") {
    rows.push({ label: "Output", valueHtml: escapeHtml(formatDemand(result.outputPowerW, result.outputCurrentA, state.project.settings.unitMode)) });
  }

  rows.push({ label: "Heat", valueHtml: escapeHtml(formatWatts(node.type === "rail" || node.type === "block" ? result.subtreeDissipationW : result.selfDissipationW)) });

  const sectionSummary = node.type === "block" ? renderBlockSectionSummary(result) : "";
  return `
    <div class="summary-table">
      ${rows.map((row) => `<div>${escapeHtml(row.label)}</div><strong>${row.valueHtml}</strong>`).join("")}
    </div>
    ${sectionSummary}
  `;
}

function renderBlockSectionSummary(result) {
  const sections = result.supplySections || [];
  if (sections.length <= 1) {
    return "";
  }

  return `
    <div class="section-table" aria-label="Block supply sections">
      <div class="section-head">Voltage</div>
      <div class="section-head">Input</div>
      <div class="section-head">Heat</div>
      ${sections.map((section) => `
        <div class="section-name">${escapeHtml(sectionTitle(section))}</div>
        <strong>${escapeHtml(formatDemand(section.inputPowerW, section.inputCurrentA, state.project.settings.unitMode))}</strong>
        <strong>${escapeHtml(formatWatts(section.subtreeDissipationW))}</strong>
      `).join("")}
    </div>
  `;
}

function renderProjectSummary() {
  const totals = state.calc.totals;
  return `
    <div class="project-summary">
      <div class="summary-row"><span>Total power</span><strong>${escapeHtml(formatWatts(totals.inputPowerW))}</strong></div>
      <div class="summary-row"><span>Total heat</span><strong>${escapeHtml(formatWatts(totals.subtreeDissipationW))}</strong></div>
      <div class="summary-row"><span>Rails</span><strong>${state.project.roots.length}</strong></div>
    </div>
  `;
}

function renderNodeErrors(nodeId) {
  const errors = state.calc.errors.filter((error) => error.nodeId === nodeId);
  if (!errors.length) {
    return "";
  }
  return `
    <div class="error-list">
      ${errors.map((error) => `<div>${escapeHtml(error.field)}: ${escapeHtml(error.message)}</div>`).join("")}
    </div>
  `;
}

function segmentButton(action, label, active) {
  return `<button class="seg-button${active ? " is-active" : ""}" data-action="${escapeAttribute(action)}" type="button">${escapeHtml(label)}</button>`;
}

function toolbarButton(action, label, title) {
  return `<button class="tool-button" data-action="${escapeAttribute(action)}" title="${escapeAttribute(title)}" type="button">${escapeHtml(label)}</button>`;
}

function textField(field, label, value, placeholder = "") {
  return `
    <label class="field">
      <span>${escapeHtml(label)}</span>
      <input data-field="${escapeAttribute(field)}" value="${escapeAttribute(value)}" placeholder="${escapeAttribute(placeholder)}" />
    </label>
  `;
}

function numberField(field, label, value) {
  return `
    <label class="field">
      <span>${escapeHtml(label)}</span>
      <input data-field="${escapeAttribute(field)}" type="number" min="0" step="any" value="${escapeAttribute(value)}" />
    </label>
  `;
}

function textAreaField(field, label, value, placeholder = "") {
  return `
    <label class="field field-wide">
      <span>${escapeHtml(label)}</span>
      <textarea data-field="${escapeAttribute(field)}" placeholder="${escapeAttribute(placeholder)}">${escapeHtml(value)}</textarea>
    </label>
  `;
}

function selectField(field, label, value, options) {
  return `
    <label class="field">
      <span>${escapeHtml(label)}</span>
      <select data-field="${escapeAttribute(field)}">
        ${options.map((option) => `<option value="${escapeAttribute(option.value)}"${option.value === value ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}
      </select>
    </label>
  `;
}

function lineStyleFields(node) {
  const style = normalizedLineStyle(node.lineStyle);
  return `
    ${selectField("lineStyle.color", "Line color", style.color, LINE_STYLE_COLORS)}
    ${selectField("lineStyle.thickness", "Line weight", style.thickness, LINE_STYLE_THICKNESSES)}
    ${selectField("lineStyle.pattern", "Line pattern", style.pattern, LINE_STYLE_PATTERNS)}
  `;
}

function supplySelectField(node) {
  if (node.type === "rail") {
    return "";
  }

  const options = availableSupplyRailsForNode(node);
  if (options.length <= 1) {
    return "";
  }

  const inheritedRailId = inheritedSupplyRailId(node);
  const inheritedLabel = supplyVoltageLabel(inheritedRailId);
  const selectedRailId = String(node.supplyRailId || "");
  const selectedSupply = selectedRailId ? supplySourceForId(selectedRailId) : null;
  const hasSelectedOption = options.some((rail) => rail.id === selectedRailId);
  const missingOption = selectedRailId && !hasSelectedOption
    ? `<option value="${escapeAttribute(selectedRailId)}" selected>Missing supply</option>`
    : "";

  return `
    <label class="field">
      <span>Supply</span>
      <select data-field="supplyRailId">
        <option value=""${selectedRailId ? "" : " selected"}>Inherit${inheritedLabel ? ` (${escapeHtml(inheritedLabel)})` : ""}</option>
        ${missingOption}
        ${options.map((rail) => `<option value="${escapeAttribute(rail.id)}"${selectedSupply?.id === rail.id ? " selected" : ""}>${escapeHtml(railOptionLabel(rail))}</option>`).join("")}
      </select>
    </label>
  `;
}

function blockSupplyFields(node) {
  const supplies = blockSupplyOptions(node);
  if (supplies.length <= 1) {
    return "";
  }

  const primaryRailId = primarySupplyRailId(node);
  const selectedRailIds = new Set(blockSupplyRailIds(node));

  return `
    <div class="field supply-field">
      <span>Supplies</span>
      <div class="supply-options">
        ${supplies.map((supply) => {
          const isPrimary = supply.id === primaryRailId;
          const checked = selectedRailIds.has(supply.id);
          return `
            <label class="supply-option${isPrimary ? " is-primary" : ""}">
              <input type="checkbox" data-block-supply-rail-id="${escapeAttribute(supply.id)}"${checked ? " checked" : ""}${isPrimary ? " disabled" : ""} />
              <span class="supply-name">${escapeHtml(supplySourceName(supply.id) || "Supply")}</span>
              <span class="supply-voltage">${escapeHtml(supplyDetailLabel(supply))}</span>
            </label>
          `;
        }).join("")}
      </div>
    </div>
  `;
}

function handleAction(action) {
  if (action === "mode:power") {
    state.project.settings.displayMode = "power";
  } else if (action === "mode:dissipation") {
    state.project.settings.displayMode = "dissipation";
  } else if (action.startsWith("units:")) {
    state.project.settings.unitMode = action.split(":")[1];
  } else if (action === "add-rail") {
    addRail();
    pendingFocus = inspectorFieldFocus("name", true);
  } else if (action === "add-load") {
    addChild("load");
    pendingFocus = inspectorFieldFocus("name", true);
  } else if (action === "add-regulator") {
    addChild("regulator");
    pendingFocus = inspectorFieldFocus("name", true);
  } else if (action === "add-block") {
    addChild("block");
    pendingFocus = inspectorFieldFocus("name", true);
  } else if (action === "delete-node") {
    deleteSelectedNode();
  } else if (action === "make-unique") {
    makeSelectedBlockUnique();
    pendingFocus = inspectorFieldFocus("name", true);
  } else if (action === "neaten") {
    autoLayout();
  } else if (action === "save-json") {
    saveJsonFile();
    return;
  } else if (action === "zoom-in") {
    zoomCanvasBy(ZOOM_BUTTON_FACTOR);
    return;
  } else if (action === "zoom-out") {
    zoomCanvasBy(1 / ZOOM_BUTTON_FACTOR);
    return;
  } else if (action === "load-json") {
    document.querySelector("#json-loader")?.click();
    return;
  } else if (action === "reset-sample") {
    state.project = createSampleProject();
    selectSingleNode(state.project.roots[0] || null);
  }

  persistProject();
  render();
}

function handleFieldTab(event) {
  const fieldElement = event.target.closest("[data-field]");
  if (!fieldElement || !app.contains(fieldElement)) {
    return;
  }

  const fields = inspectorFieldControls();
  const currentIndex = fields.indexOf(fieldElement);
  if (currentIndex === -1) {
    return;
  }

  const nextIndex = currentIndex + (event.shiftKey ? -1 : 1);
  const nextFocus = inspectorFocusTokenFor(fields[nextIndex], fields);
  if (!nextFocus) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  pendingFocus = nextFocus;
  if (!updateField(fieldElement.dataset.field, fieldElement.value)) {
    restorePendingFocus();
  }
}

function handleCanvasWheel(event) {
  if (!event.target.closest(".canvas-wrap")) {
    return;
  }

  event.preventDefault();
  const factor = Math.pow(1.0015, -event.deltaY);
  zoomCanvasBy(factor, { clientX: event.clientX, clientY: event.clientY });
}

function zoomCanvasBy(factor, anchor = null) {
  setCanvasZoom(canvasZoom() * factor, anchor);
}

function setCanvasZoom(value, anchor = null) {
  const oldZoom = canvasZoom();
  const nextZoom = clampZoom(value);
  if (Math.abs(nextZoom - oldZoom) < 0.001) {
    return;
  }

  pendingCanvasScroll = zoomScrollFor(nextZoom, oldZoom, anchor);
  state.project.settings.zoom = nextZoom;
  persistProject();
  render();
}

function zoomScrollFor(nextZoom, oldZoom, anchor = null) {
  const canvasScroll = app.querySelector(".canvas-scroll");
  if (!canvasScroll) {
    return null;
  }

  const rect = canvasScroll.getBoundingClientRect();
  const offsetX = anchor ? anchor.clientX - rect.left : canvasScroll.clientWidth / 2;
  const offsetY = anchor ? anchor.clientY - rect.top : canvasScroll.clientHeight / 2;
  const logicalX = (canvasScroll.scrollLeft + offsetX) / oldZoom;
  const logicalY = (canvasScroll.scrollTop + offsetY) / oldZoom;
  return {
    left: Math.max(0, Math.round(logicalX * nextZoom - offsetX)),
    top: Math.max(0, Math.round(logicalY * nextZoom - offsetY)),
  };
}

function handleKeyboardShortcut(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isEditableEventTarget(event.target)) {
    return;
  }

  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === "Delete" || key === "Backspace") {
    if (!state.selectedId) {
      return;
    }
    event.preventDefault();
    deleteSelectedNode();
    persistProject();
    render();
    return;
  }

  if (key === "l" || key === "r" || key === "b") {
    const typeByKey = { l: "load", r: "regulator", b: "block" };
    event.preventDefault();
    addChild(typeByKey[key]);
    pendingFocus = inspectorFieldFocus("name", true);
    persistProject();
    render();
    return;
  }

  if (key === "+") {
    event.preventDefault();
    adjustSelectedQuantity(1);
    return;
  }

  if (key === "-") {
    event.preventDefault();
    adjustSelectedQuantity(-1);
  }
}

function isEditableEventTarget(target) {
  if (!target?.closest) {
    return false;
  }
  return !!target.closest("input, textarea, select, [contenteditable='true']");
}

function adjustSelectedQuantity(delta) {
  const node = getNode(state.selectedId);
  if (!node || !hasQuantity(node)) {
    return;
  }

  node.quantity = Math.max(1, Math.round(Number(node.quantity || 1) + delta));
  persistProject();
  render();
}

function hasQuantity(node) {
  return node.type === "load" || node.type === "regulator" || node.type === "block";
}

function updateField(field, value, options = {}) {
  const { renderAfter = true } = options;
  const node = getNode(state.selectedId);
  if (!node) {
    return false;
  }

  if (!setNodeFieldValue(node, field, value)) {
    return false;
  }

  persistProject();
  if (renderAfter) {
    render();
  } else {
    deferredFieldRender = true;
  }
  return true;
}

function setNodeFieldValue(node, field, value) {
  if (field.startsWith("lineStyle.")) {
    const lineField = field.split(".")[1];
    const currentStyle = normalizedLineStyle(node.lineStyle);
    const nextStyle = { ...currentStyle, [lineField]: value };
    const normalizedNextStyle = normalizedLineStyle(nextStyle);
    if (
      currentStyle.color === normalizedNextStyle.color
      && currentStyle.thickness === normalizedNextStyle.thickness
      && currentStyle.pattern === normalizedNextStyle.pattern
    ) {
      return false;
    }
    node.lineStyle = normalizedNextStyle;
    return true;
  }

  if (field === "quantity" || field === "efficiency") {
    const nextValue = Number(value);
    if (Object.is(node[field], nextValue)) {
      return false;
    }
    node[field] = nextValue;
    return true;
  }

  if (field === "supplyRailId") {
    const currentValue = String(node.supplyRailId || "");
    if (currentValue === value) {
      return false;
    }
    if (value) {
      node.supplyRailId = value;
    } else {
      delete node.supplyRailId;
    }
    return true;
  }

  if (String(node[field] ?? "") === value) {
    return false;
  }

  node[field] = value;
  return true;
}

function updateBlockSupply(railId, checked) {
  const node = getNode(state.selectedId);
  if (!node || node.type !== "block") {
    return;
  }

  const primaryRailId = primarySupplyRailId(node);
  const railIds = new Set((node.supplyRailIds || []).filter((id) => supplySourceForId(id)));
  if (checked) {
    railIds.add(railId);
  } else {
    railIds.delete(railId);
  }
  if (primaryRailId) {
    railIds.delete(primaryRailId);
  }
  node.supplyRailIds = Array.from(railIds);
  persistProject();
  render();
}

function startConnectionDrag(event, portElement) {
  const node = getNode(portElement.dataset.portNodeId);
  const role = portElement.dataset.portRole;
  if (!node || !isValidPortRole(node, role)) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();

  const start = portPointForNode(node, role);
  connectDrag = {
    sourceNodeId: node.id,
    role,
    pointerId: event.pointerId,
    start,
    end: start,
  };

  try {
    portElement.setPointerCapture(event.pointerId);
  } catch (error) {
    // Pointer capture is a convenience here; the app-level listeners still keep the gesture intact.
  }

  setConnectionPreview(connectionPath(start, start, role));
  applyConnectionHover();
}

function updateConnectionDrag(event) {
  if (!connectDrag) {
    return;
  }

  event.preventDefault();
  connectDrag.end = canvasPointForEvent(event);
  const candidate = connectionCandidateFromEvent(event);
  setConnectionPreview(connectionPath(connectDrag.start, connectDrag.end, connectDrag.role, candidate?.endRole));
  applyConnectionHover(candidate);
}

function finishConnectionDrag(event) {
  if (!connectDrag) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  suppressNextClick = true;

  const candidate = connectionCandidateFromEvent(event);
  const shouldConnect = candidate?.valid && connectNodes(candidate.sourceId, candidate.targetId);

  cancelConnectionDrag();

  if (shouldConnect) {
    persistProject();
    render();
  }
}

function cancelConnectionDrag() {
  clearConnectionPreview();
  clearConnectionHover();
  connectDrag = null;
}

function connectionCandidateFromEvent(event) {
  if (!connectDrag) {
    return null;
  }

  const element = document.elementFromPoint(event.clientX, event.clientY);
  const port = element?.closest?.("[data-port-role]");
  const nodeElement = port?.closest("[data-node-id]") || element?.closest?.("[data-node-id]");
  const endNodeId = port?.dataset.portNodeId || nodeElement?.dataset.nodeId || "";
  const endRole = port?.dataset.portRole || oppositePortRole(connectDrag.role);

  if (!endNodeId) {
    return null;
  }

  const sourceId = connectDrag.role === "out" ? connectDrag.sourceNodeId : endNodeId;
  const targetId = connectDrag.role === "out" ? endNodeId : connectDrag.sourceNodeId;
  const roleMismatch = connectDrag.role === endRole;
  const validation = roleMismatch ? { valid: false } : validateConnection(sourceId, targetId);

  return {
    ...validation,
    sourceId,
    targetId,
    nodeId: endNodeId,
    endRole,
  };
}

function validateConnection(sourceId, targetId) {
  const source = getNode(sourceId);
  const target = getNode(targetId);
  if (!source || !target || source.id === target.id) {
    return { valid: false };
  }
  if (!canHaveChildren(source) || target.type === "rail") {
    return { valid: false };
  }

  const childMap = childrenMap();
  if (descendantIds(target.id, childMap).includes(source.id)) {
    return { valid: false };
  }

  return { valid: true };
}

function connectNodes(sourceId, targetId) {
  if (!validateConnection(sourceId, targetId).valid) {
    return false;
  }

  const source = getNode(sourceId);
  const target = getNode(targetId);
  target.parentId = source.id;
  state.project.roots = state.project.roots.filter((id) => id !== target.id);
  normalizeSupplyForNewParent(target);
  selectSingleNode(target.id);
  return true;
}

function normalizeSupplyForNewParent(node) {
  if (node.type === "rail") {
    return;
  }

  const availableRailIds = availableSupplyRailsForNode(node).map((rail) => rail.id);
  if (node.supplyRailId && !availableRailIds.includes(node.supplyRailId)) {
    delete node.supplyRailId;
  }

  if (node.type === "block") {
    const primaryRailId = primarySupplyRailId(node);
    node.supplyRailIds = uniqueIds(node.supplyRailIds || []).filter((railId) => railId !== primaryRailId && supplySourceForId(railId));
  }
}

function isValidPortRole(node, role) {
  if (role === "out") {
    return canHaveChildren(node);
  }
  if (role === "in") {
    return node.type !== "rail";
  }
  return false;
}

function oppositePortRole(role) {
  return role === "in" ? "out" : "in";
}

function applyConnectionHover(candidate = null) {
  const elements = Array.from(app.querySelectorAll(".tree-node"));
  for (const element of elements) {
    element.classList.remove("is-connection-source", "is-connectable", "is-rejecting");
  }

  if (!connectDrag) {
    return;
  }

  for (const element of elements) {
    const nodeId = element.dataset.nodeId;
    if (nodeId === connectDrag.sourceNodeId) {
      element.classList.add("is-connection-source");
      continue;
    }

    const sourceId = connectDrag.role === "out" ? connectDrag.sourceNodeId : nodeId;
    const targetId = connectDrag.role === "out" ? nodeId : connectDrag.sourceNodeId;
    if (validateConnection(sourceId, targetId).valid) {
      element.classList.add("is-connectable");
    }
  }

  if (candidate?.nodeId && !candidate.valid) {
    nodeElementForId(candidate.nodeId)?.classList.add("is-rejecting");
  }
}

function clearConnectionHover() {
  for (const element of app.querySelectorAll(".tree-node")) {
    element.classList.remove("is-connection-source", "is-connectable", "is-rejecting");
  }
}

function nodeElementForId(nodeId) {
  return Array.from(app.querySelectorAll(".tree-node")).find((element) => element.dataset.nodeId === nodeId) || null;
}

function setConnectionPreview(path) {
  const svg = app.querySelector(".links");
  if (!svg) {
    return;
  }

  let preview = svg.querySelector(".connection-preview-path");
  if (!preview) {
    preview = document.createElementNS("http://www.w3.org/2000/svg", "path");
    preview.classList.add("connection-preview-path");
    svg.append(preview);
  }
  preview.setAttribute("d", path);
}

function clearConnectionPreview() {
  app.querySelector(".connection-preview-path")?.remove();
}

function connectionPath(start, end, startRole = "out", endRole = oppositePortRole(startRole)) {
  const distance = Math.abs(end.x - start.x);
  const tension = Math.max(70, Math.min(180, distance * 0.45));
  const startDirection = startRole === "in" ? -1 : 1;
  const endDirection = endRole === "out" ? 1 : -1;
  return `M ${start.x} ${start.y} C ${start.x + startDirection * tension} ${start.y}, ${end.x + endDirection * tension} ${end.y}, ${end.x} ${end.y}`;
}

function portPointForNode(node, role) {
  const size = nodeSize(node);
  return {
    x: Number(node.x || 0) + (role === "out" ? size.width : 0),
    y: Number(node.y || 0) + size.height / 2,
  };
}

function canvasPointForEvent(event) {
  const canvas = app.querySelector(".canvas");
  const rect = canvas?.getBoundingClientRect();
  if (!rect) {
    return { x: 0, y: 0 };
  }
  const zoom = canvasZoom();
  return {
    x: Math.round((event.clientX - rect.left) / zoom),
    y: Math.round((event.clientY - rect.top) / zoom),
  };
}

function schedulePendingFocusRestore() {
  if (!pendingFocus) {
    return;
  }

  if (pendingFocusRestore) {
    return;
  }

  const restore = () => {
    pendingFocusRestore = null;
    restorePendingFocus();
  };
  pendingFocusRestore = window.requestAnimationFrame
    ? window.requestAnimationFrame(restore)
    : window.setTimeout(restore, 0);
}

function restorePendingFocus() {
  if (!pendingFocus) {
    return;
  }

  const focus = pendingFocus;
  pendingFocus = null;
  const target = elementForFocusToken(focus);
  if (!target) {
    return;
  }

  target.focus();
  if (focus.select && typeof target.select === "function") {
    target.select();
  }
}

function commitActiveFieldBeforePointer(event) {
  const fieldElement = activeFieldElement();
  if (!fieldElement || fieldElement.contains(event.target)) {
    return;
  }

  updateField(fieldElement.dataset.field, fieldElement.value, { renderAfter: false });
}

function activeFieldElement() {
  const activeElement = document.activeElement;
  if (!activeElement?.closest) {
    return null;
  }
  const fieldElement = activeElement.closest("[data-field]");
  return fieldElement && app.contains(fieldElement) ? fieldElement : null;
}

function inspectorFieldFocus(field, select = false) {
  return { kind: "inspector-field", field, select };
}

function inspectorIndexedFieldFocus(field, index, select = false) {
  return { kind: "inspector-field", field, index, select };
}

function inspectorFieldControls() {
  return Array.from(app.querySelectorAll(".inspector [data-field]")).filter(isVisibleFocusable);
}

function inspectorFocusTokenFor(element, fields = inspectorFieldControls()) {
  if (!element?.dataset.field) {
    return null;
  }
  const sameFieldIndex = fields.filter((candidate) => candidate.dataset.field === element.dataset.field).indexOf(element);
  return inspectorIndexedFieldFocus(element.dataset.field, Math.max(0, sameFieldIndex), false);
}

function focusableControls() {
  return Array.from(app.querySelectorAll("button, input, select, textarea, [tabindex]")).filter(isVisibleFocusable);
}

function focusTokenFor(element, focusables = focusableControls()) {
  if (!element) {
    return null;
  }

  if (element.dataset.field) {
    return { ...inspectorFieldFocus(element.dataset.field), order: focusables.indexOf(element) };
  }

  if (element.dataset.projectName === "true") {
    return { kind: "project-name", order: focusables.indexOf(element) };
  }

  if (element.dataset.action) {
    const matchingActions = focusables.filter((candidate) => candidate.dataset.action === element.dataset.action);
    return {
      kind: "action",
      action: element.dataset.action,
      index: Math.max(0, matchingActions.indexOf(element)),
      order: focusables.indexOf(element),
    };
  }

  if (element.id) {
    return { kind: "id", id: element.id, order: focusables.indexOf(element) };
  }

  return null;
}

function elementForFocusToken(focus) {
  const fallback = () => {
    if (!Number.isInteger(focus.order)) {
      return null;
    }
    const controls = focusableControls();
    return controls[Math.min(focus.order, controls.length - 1)] || null;
  };

  if (focus.kind === "inspector-field") {
    const matches = inspectorFieldControls().filter((element) => element.dataset.field === focus.field);
    return matches[Math.max(0, focus.index || 0)] || fallback();
  }

  if (focus.kind === "project-name") {
    return app.querySelector("[data-project-name='true']") || fallback();
  }

  if (focus.kind === "action") {
    return focusableControls().filter((element) => element.dataset.action === focus.action)[focus.index] || fallback();
  }

  if (focus.kind === "id") {
    return document.getElementById(focus.id) || fallback();
  }

  return null;
}

function isVisibleFocusable(element) {
  if (element.disabled || element.getAttribute("tabindex") === "-1") {
    return false;
  }
  return !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
}

function addRail() {
  const railCount = state.project.roots.length + 1;
  const id = makeId("rail");
  const y = 80 + state.project.roots.length * 150;
  state.project.roots.push(id);
  state.project.nodes.push({
    id,
    type: "rail",
    name: `Rail ${railCount}`,
    voltage: "5V",
    lineStyle: nextLineStyle(),
    x: 80,
    y,
  });
  selectSingleNode(id);
}

function addChild(type) {
  const parent = selectedParent();
  if (!parent) {
    addRail();
    return;
  }

  const id = makeId(type);
  const siblingCount = state.project.nodes.filter((node) => node.parentId === parent.id).length;
  const size = nodeSize(parent);
  const node = {
    ...defaultNode(type),
    id,
    parentId: parent.id,
    x: Number(parent.x || 80) + size.width + childHorizontalGap(parent),
    y: Number(parent.y || 80) + siblingCount * 96,
  };

  state.project.nodes.push(node);
  selectSingleNode(id);
}

function defaultNode(type) {
  if (type === "load") {
    return {
      type,
      name: "New load",
      manufacturer: "",
      partNumber: "",
      voltage: "",
      powerEntry: "0mA",
      dissipationEntry: "0W",
      quantity: 1,
      notes: "",
    };
  }

  if (type === "regulator") {
    return {
      type,
      name: "New regulator",
      manufacturer: "",
      partNumber: "",
      outputVoltage: "3.3V",
      lineStyle: nextLineStyle(),
      efficiency: 90,
      quantity: 1,
      notes: "",
    };
  }

  return {
    type,
    name: "Block",
    quantity: 2,
    notes: "",
  };
}

function childHorizontalGap(parent) {
  return parent.type === "block" ? BLOCK_DOWNSTREAM_SEGMENT + 20 : 100;
}

function deleteSelectedNode() {
  const node = getNode(state.selectedId);
  if (!node) {
    return;
  }

  const childrenByParent = childrenMap();
  const removeIds = new Set([node.id, ...descendantIds(node.id, childrenByParent)]);
  state.project.nodes = state.project.nodes.filter((candidate) => !removeIds.has(candidate.id));
  state.project.roots = state.project.roots.filter((id) => !removeIds.has(id));
  selectSingleNode(node.parentId || state.project.roots[0] || state.project.nodes[0]?.id || null);
}

function makeSelectedBlockUnique() {
  const source = getNode(state.selectedId);
  if (!source || source.type !== "block" || Number(source.quantity || 1) <= 1) {
    return;
  }

  const childMap = childrenMap();
  const sourceIds = [source.id, ...descendantIds(source.id, childMap)];
  const idMap = new Map(sourceIds.map((oldId) => [oldId, makeId("copy")]));
  const sourceBounds = boundsFor(sourceIds) || { x: source.x, y: source.y, width: NODE_WIDTH, height: NODE_HEIGHT };
  const offsetX = 46;
  const offsetY = Math.max(122, sourceBounds.height + 38);

  source.quantity = Number(source.quantity) - 1;

  const clones = sourceIds.map((oldId) => {
    const original = getNode(oldId);
    const clone = structuredCloneSafe(original);
    clone.id = idMap.get(oldId);
    clone.x = Number(original.x || 0) + offsetX;
    clone.y = Number(original.y || 0) + offsetY;

    if (oldId === source.id) {
      clone.parentId = source.parentId;
      clone.quantity = 1;
      clone.name = `${source.name || "Block"} unique`;
    } else {
      clone.parentId = idMap.get(original.parentId);
    }

    return clone;
  });

  state.project.nodes.push(...clones);
  selectSingleNode(clones[0].id);
}

function selectedParent() {
  const selected = getNode(state.selectedId);
  if (selected && canHaveChildren(selected)) {
    return selected;
  }
  if (selected?.parentId) {
    const parent = getNode(selected.parentId);
    if (parent && canHaveChildren(parent)) {
      return parent;
    }
  }
  return getNode(state.project.roots[0]);
}

function autoLayout() {
  const childMap = childrenMap();
  const nodeOrder = new Map(state.project.nodes.map((node, index) => [node.id, index]));
  const subtreeHeightCache = new Map();
  const top = 70;
  const left = 72;
  const siblingGap = Math.max(28, V_STEP - NODE_HEIGHT);
  const rootStackStep = RAIL_HEIGHT + siblingGap;
  const rootBranchGap = V_STEP;
  let branchCursorY = top;

  for (const [index, rootId] of state.project.roots.entries()) {
    const node = getNode(rootId);
    if (!node) {
      continue;
    }

    const children = orderedChildren(node);
    const preferredY = top + index * rootStackStep;
    const rootY = children.length ? Math.max(preferredY, branchCursorY) : preferredY;
    const bottom = layoutNode(rootId, 0, rootY);

    if (children.length) {
      branchCursorY = Math.max(branchCursorY, bottom + rootBranchGap);
    }
  }

  function layoutNode(nodeId, depth, topY) {
    const node = getNode(nodeId);
    if (!node) {
      return topY;
    }

    const children = orderedChildren(node);
    const size = nodeSize(node);
    node.x = left + depth * H_STEP;
    node.y = Math.round(topY);

    if (!children.length) {
      return node.y + size.height;
    }

    let childCursorY = Math.max(node.y, preferredChildTop(node, children[0]));
    let bottom = node.y + size.height;

    for (const child of children) {
      const childTop = Math.max(childCursorY, preferredChildTop(node, child));
      const childBottom = layoutNode(child.id, depth + 1, childTop);
      bottom = Math.max(bottom, childBottom);
      childCursorY = childBottom + siblingGap;
    }

    return bottom;
  }

  function orderedChildren(parent) {
    const children = childMap.get(parent.id) || [];
    return children.slice().sort((a, b) => {
      const railDelta = childRailOrder(parent, a) - childRailOrder(parent, b);
      if (railDelta) {
        return railDelta;
      }

      const heightDelta = subtreeHeight(a.id) - subtreeHeight(b.id);
      if (heightDelta) {
        return heightDelta;
      }

      const yDelta = Number(a.y || 0) - Number(b.y || 0);
      if (yDelta) {
        return yDelta;
      }

      return (nodeOrder.get(a.id) || 0) - (nodeOrder.get(b.id) || 0);
    });
  }

  function childRailOrder(parent, child) {
    if (!isSectionedBlock(parent)) {
      return 0;
    }

    const railIds = blockSupplyRailIds(parent);
    const index = railIds.indexOf(directChildSupplyRailId(child, parent));
    return index === -1 ? railIds.length : index;
  }

  function subtreeHeight(nodeId) {
    if (subtreeHeightCache.has(nodeId)) {
      return subtreeHeightCache.get(nodeId);
    }

    const node = getNode(nodeId);
    if (!node) {
      return 0;
    }

    const children = childMap.get(nodeId) || [];
    const ownHeight = nodeSize(node).height;
    const childrenHeight = children.reduce((sum, child, index) => {
      return sum + subtreeHeight(child.id) + (index ? siblingGap : 0);
    }, 0);
    const height = Math.max(ownHeight, childrenHeight);
    subtreeHeightCache.set(nodeId, height);
    return height;
  }

  function preferredChildTop(parent, child) {
    const childHeight = nodeSize(child).height;
    const anchorY = isSectionedBlock(parent)
      ? blockSectionCenterY(parent, directChildSupplyRailId(child, parent))
      : Number(parent.y || 0) + nodeSize(parent).height / 2;
    return Math.round(anchorY - childHeight / 2);
  }
}

async function saveJsonFile() {
  const json = JSON.stringify(state.project, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const filename = `${slugify(state.project.name || "powertoy")}.json`;

  if (typeof window.showSaveFilePicker === "function") {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [
          {
            description: "JSON file",
            accept: { "application/json": [".json"] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return;
    } catch (error) {
      if (error?.name === "AbortError") {
        return;
      }
      console.warn("Could not use save picker; falling back to browser download.", error);
    }
  }

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function loadJsonFile(file) {
  if (!file) {
    return;
  }
  try {
    const loaded = JSON.parse(await file.text());
    normalizeProject(loaded);
    state.project = loaded;
    selectSingleNode(state.project.roots[0] || state.project.nodes[0]?.id || null);
    persistProject();
    render();
  } catch (error) {
    window.alert(`Could not load JSON: ${error.message}`);
  }
}

function loadProject() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const project = JSON.parse(raw);
      normalizeProject(project);
      return project;
    }
  } catch (error) {
    localStorage.removeItem(STORAGE_KEY);
  }
  return createSampleProject();
}

function persistProject() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project));
}

function normalizeProject(project) {
  project.version = project.version || 1;
  project.name = project.name || "Untitled Power Tree";
  project.settings = {
    displayMode: project.settings?.displayMode || "power",
    unitMode: project.settings?.unitMode || "both",
    zoom: clampZoom(project.settings?.zoom || 1),
  };
  project.nodes = Array.isArray(project.nodes) ? project.nodes : [];
  project.roots = Array.isArray(project.roots) ? project.roots : project.nodes.filter((node) => node.type === "rail" && !node.parentId).map((node) => node.id);

  const rootSet = new Set(project.roots);
  let supplyStyleIndex = 0;
  for (const node of project.nodes) {
    node.id = node.id || makeId(node.type || "node");
    node.type = node.type || "load";
    node.name = node.name || node.type;
    node.x = Number.isFinite(Number(node.x)) ? Number(node.x) : 80;
    node.y = Number.isFinite(Number(node.y)) ? Number(node.y) : 80;
    if (node.type === "rail" || node.type === "regulator") {
      node.lineStyle = normalizedLineStyle(node.lineStyle, defaultLineStyle(supplyStyleIndex));
      supplyStyleIndex += 1;
    }
    if (node.type === "regulator") {
      node.outputVoltage = node.outputVoltage || "3.3V";
      node.efficiency = Number.isFinite(Number(node.efficiency)) ? Number(node.efficiency) : 90;
      node.quantity = Number.isFinite(Number(node.quantity)) ? Number(node.quantity) : 1;
      node.notes = String(node.notes || "");
    }
    if (node.type === "load" || node.type === "block") {
      node.quantity = Number.isFinite(Number(node.quantity)) ? Number(node.quantity) : 1;
      node.notes = String(node.notes || "");
    }
    if (node.type === "block") {
      node.supplyRailIds = uniqueIds(Array.isArray(node.supplyRailIds) ? node.supplyRailIds : []);
    }
    if (node.type === "rail" && !node.parentId && !rootSet.has(node.id)) {
      project.roots.push(node.id);
      rootSet.add(node.id);
    }
  }

  const nodeById = new Map(project.nodes.map((node) => [node.id, node]));
  for (const node of project.nodes) {
    if (node.type === "rail") {
      continue;
    }

    const supplyRailId = String(node.supplyRailId || "");
    if (supplyRailId && !localAvailableSupplyIds(node).includes(supplyRailId)) {
      delete node.supplyRailId;
    }

    if (node.type === "block") {
      const primarySupplyId = localPrimarySupplyId(node);
      node.supplyRailIds = uniqueIds(node.supplyRailIds || [])
        .filter((supplyId) => supplyId !== primarySupplyId && localSupplySourceForId(supplyId));
    }
  }

  function localSupplySourceForId(supplyId) {
    const source = nodeById.get(supplyId);
    return source?.type === "rail" || source?.type === "regulator" ? source : null;
  }

  function localAvailableSupplyIds(node) {
    const supplyIds = [localInheritedSupplyId(node)];
    const visited = new Set();
    let parent = nodeById.get(node.parentId);
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id);
      if (parent.type === "block") {
        supplyIds.push(...localBlockSupplyIds(parent));
      }
      parent = nodeById.get(parent.parentId);
    }
    return uniqueIds(supplyIds).filter((supplyId) => localSupplySourceForId(supplyId));
  }

  function localBlockSupplyIds(node) {
    if (node?.type !== "block") {
      return [];
    }
    return uniqueIds([localPrimarySupplyId(node), ...(node.supplyRailIds || [])])
      .filter((supplyId) => localSupplySourceForId(supplyId));
  }

  function localPrimarySupplyId(node) {
    return String(node?.supplyRailId || "") || localInheritedSupplyId(node);
  }

  function localInheritedSupplyId(node) {
    const visited = new Set();
    let parent = nodeById.get(node?.parentId);
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id);
      if (parent.type === "regulator") {
        return parent.id;
      }
      if (parent.type === "rail") {
        return parent.id;
      }
      if (parent.supplyRailId && localSupplySourceForId(parent.supplyRailId)) {
        return parent.supplyRailId;
      }
      parent = nodeById.get(parent.parentId);
    }
    return "";
  }
}

function normalizeSelection() {
  const ids = Array.isArray(state.selectedIds) && state.selectedIds.length
    ? state.selectedIds
    : state.selectedId ? [state.selectedId] : [];
  const validIds = uniqueIds(ids).filter((id) => getNode(id));

  if (validIds.length) {
    setSelectionIds(validIds, state.selectedId);
    return;
  }

  clearSelection();
}

function selectNodeFromEvent(nodeId, event) {
  if (isAdditiveSelectionEvent(event)) {
    toggleNodeSelection(nodeId);
    return;
  }

  selectSingleNode(nodeId);
}

function dragSelectionIdsForNode(nodeId, event) {
  const ids = selectedNodeIds();
  if (isAdditiveSelectionEvent(event)) {
    return ids.includes(nodeId) ? ids : [...ids, nodeId];
  }

  if (ids.length > 1 && ids.includes(nodeId)) {
    return ids;
  }

  return [nodeId];
}

function toggleNodeSelection(nodeId) {
  const ids = selectedNodeIds();
  if (ids.includes(nodeId)) {
    const nextIds = ids.filter((id) => id !== nodeId);
    setSelectionIds(nextIds.length ? nextIds : [nodeId], state.selectedId === nodeId ? nextIds[0] || nodeId : state.selectedId);
    return;
  }

  setSelectionIds([...ids, nodeId], nodeId);
}

function selectSingleNode(nodeId) {
  if (!nodeId || !getNode(nodeId)) {
    state.selectedId = null;
    state.selectedIds = [];
    return;
  }

  state.selectedId = nodeId;
  state.selectedIds = [nodeId];
}

function setSelectionIds(ids, primaryId = ids[0] || null) {
  const validIds = uniqueIds(ids).filter((id) => getNode(id));
  state.selectedIds = validIds;
  state.selectedId = validIds.includes(primaryId) ? primaryId : validIds[0] || null;
}

function clearSelection() {
  state.selectedId = null;
  state.selectedIds = [];
}

function selectedNodeIds() {
  const ids = Array.isArray(state.selectedIds) && state.selectedIds.length
    ? state.selectedIds
    : state.selectedId ? [state.selectedId] : [];
  return uniqueIds(ids).filter((id) => getNode(id));
}

function isNodeSelected(nodeId) {
  return selectedNodeIds().includes(nodeId);
}

function isMultiSelection() {
  return selectedNodeIds().length > 1;
}

function isAdditiveSelectionEvent(event) {
  return event.shiftKey || event.metaKey || event.ctrlKey;
}

function nodeMetric(node, result) {
  if (state.project.settings.displayMode === "dissipation") {
    const heat = node.type === "rail" || node.type === "block" ? result.subtreeDissipationW : result.selfDissipationW;
    return formatWatts(heat);
  }
  if (node.type === "block" && (result.supplySections || []).length > 1) {
    return `${result.supplySections.length} sections / ${formatWatts(result.inputPowerW)}`;
  }
  return formatDemand(result.inputPowerW, result.inputCurrentA, state.project.settings.unitMode);
}

function nodeKindLabel(node) {
  if (node.type === "rail") {
    return node.voltage || "Rail";
  }
  if (node.type === "regulator") {
    return "Regulator";
  }
  if (node.type === "block") {
    return "Block";
  }
  return "Load";
}

function formatResultVoltage(result) {
  const voltages = Array.isArray(result.voltages) && result.voltages.length ? result.voltages : [result.voltage];
  return voltages.map((voltage) => formatVoltage(voltage)).join(", ");
}

function sectionForRail(result, railId) {
  return (result.supplySections || []).find((section) => section.railId === railId) || null;
}

function sectionMetric(section) {
  if (state.project.settings.displayMode === "dissipation") {
    return formatWatts(section.subtreeDissipationW);
  }
  return formatDemand(section.inputPowerW, section.inputCurrentA, state.project.settings.unitMode);
}

function sectionTitle(section) {
  const name = supplySourceName(section.railId) || section.name || "Rail";
  const voltage = supplyVoltageLabel(section.railId) || formatVoltage(section.voltage);
  return name === voltage ? name : `${name} ${voltage}`;
}

function rootRails() {
  return state.project.roots.map((id) => getNode(id)).filter((node) => node?.type === "rail");
}

function nextLineStyle() {
  const supplyCount = state.project.nodes.filter((node) => node.type === "rail" || node.type === "regulator").length;
  return defaultLineStyle(supplyCount);
}

function defaultLineStyle(index) {
  return { ...DEFAULT_LINE_STYLES[index % DEFAULT_LINE_STYLES.length] };
}

function normalizedLineStyle(style, fallback = DEFAULT_LINE_STYLES[0]) {
  const color = lineStyleColor(style?.color || fallback.color).value;
  const thickness = lineStyleThickness(style?.thickness || fallback.thickness).value;
  const pattern = lineStylePattern(style?.pattern || fallback.pattern).value;
  return { color, thickness, pattern };
}

function lineStyleColor(value) {
  return LINE_STYLE_COLORS.find((option) => option.value === value) || LINE_STYLE_COLORS[0];
}

function lineStyleThickness(value) {
  return LINE_STYLE_THICKNESSES.find((option) => option.value === value) || LINE_STYLE_THICKNESSES[0];
}

function lineStylePattern(value) {
  return LINE_STYLE_PATTERNS.find((option) => option.value === value) || LINE_STYLE_PATTERNS[0];
}

function blockSupplyOptions(node) {
  return uniqueIds([primarySupplyRailId(node), ...rootRails().map((rail) => rail.id)])
    .map((supplyId) => supplySourceForId(supplyId))
    .filter(Boolean);
}

function railOptionLabel(supply) {
  const voltage = supplyDetailLabel(supply) ? ` (${supplyDetailLabel(supply)})` : "";
  return `${supplySourceName(supply.id) || "Supply"}${voltage}`;
}

function railDetailLabel(rail) {
  return rail.voltage && rail.voltage !== rail.name ? rail.voltage : "";
}

function supplySourceForId(sourceId) {
  const source = getNode(sourceId);
  return source?.type === "rail" || source?.type === "regulator" ? source : null;
}

function supplySourceName(sourceId) {
  const source = supplySourceForId(sourceId);
  if (source?.type === "regulator") {
    return `${source.name || "Regulator"} output`;
  }
  return source?.name || "";
}

function supplyDetailLabel(supply) {
  if (supply?.type === "regulator") {
    return supply.outputVoltage || "";
  }
  return railDetailLabel(supply);
}

function supplyVoltageLabel(supplyId) {
  const supply = supplySourceForId(supplyId);
  if (supply?.type === "regulator") {
    return supply.outputVoltage || `${supply.name || "Regulator"} output`;
  }
  return supply?.type === "rail" ? supply.voltage || supply.name || "Rail" : "";
}

function availableSupplyRailsForNode(node) {
  const railIds = [inheritedSupplyRailId(node)];
  let parent = getNode(node.parentId);
  while (parent) {
    if (parent.type === "block") {
      railIds.push(...blockSupplyRailIds(parent));
    }
    parent = getNode(parent.parentId);
  }
  return uniqueIds(railIds).map((railId) => supplySourceForId(railId)).filter(Boolean);
}

function blockSectionRows(node, result) {
  return blockSupplyRailIds(node).map((railId) => {
    const section = sectionForRail(result, railId);
    const voltage = section?.voltage ?? 0;
    const inputPowerW = section?.inputPowerW ?? 0;
    const inputCurrentA = section?.inputCurrentA ?? 0;
    return {
      railId,
      voltageLabel: supplyVoltageLabel(railId) || formatVoltage(voltage),
      metric: formatDemand(inputPowerW, inputCurrentA, state.project.settings.unitMode),
    };
  });
}

function blockSectionCenterY(node, railId) {
  const railIds = blockSupplyRailIds(node);
  const index = Math.max(0, railIds.indexOf(railId));
  return Number(node.y || 0) + BLOCK_HEADER_HEIGHT + index * BLOCK_SECTION_HEIGHT + BLOCK_SECTION_HEIGHT / 2;
}

function isSectionedBlock(node) {
  return node?.type === "block" && blockSupplyRailIds(node).length > 1;
}

function directChildSupplyRailId(child, block) {
  const supplyRailId = String(child.supplyRailId || "");
  return blockSupplyRailIds(block).includes(supplyRailId) ? supplyRailId : primarySupplyRailId(block);
}

function blockSupplyRailIds(node) {
  if (node?.type !== "block") {
    return [];
  }
  return uniqueIds([primarySupplyRailId(node), ...(node.supplyRailIds || [])]).filter((railId) => supplySourceForId(railId));
}

function primarySupplyRailId(node) {
  return String(node?.supplyRailId || "") || inheritedSupplyRailId(node);
}

function inheritedSupplyRailId(node) {
  let parent = getNode(node?.parentId);
  while (parent) {
    if (parent.type === "regulator") {
      return parent.id;
    }
    if (parent.type === "rail") {
      return parent.id;
    }
    if (parent.supplyRailId && supplySourceForId(parent.supplyRailId)) {
      return parent.supplyRailId;
    }
    parent = getNode(parent.parentId);
  }
  return "";
}

function uniqueIds(ids) {
  const seen = new Set();
  const unique = [];
  for (const id of ids) {
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

function canHaveChildren(node) {
  return node.type === "rail" || node.type === "regulator" || node.type === "block";
}

function getNode(id) {
  return state.project.nodes.find((node) => node.id === id);
}

function childrenMap() {
  const map = new Map();
  for (const node of state.project.nodes) {
    if (!node.parentId) {
      continue;
    }
    if (!map.has(node.parentId)) {
      map.set(node.parentId, []);
    }
    map.get(node.parentId).push(node);
  }
  return map;
}

function descendantIds(nodeId, childMap) {
  const ids = [];
  const children = childMap.get(nodeId) || [];
  for (const child of children) {
    ids.push(child.id, ...descendantIds(child.id, childMap));
  }
  return ids;
}

function boundsFor(ids) {
  const nodes = ids.map((id) => getNode(id)).filter(Boolean);
  if (!nodes.length) {
    return null;
  }

  const left = Math.min(...nodes.map((node) => Number(node.x || 0)));
  const top = Math.min(...nodes.map((node) => Number(node.y || 0)));
  const right = Math.max(...nodes.map((node) => Number(node.x || 0) + nodeSize(node).width));
  const bottom = Math.max(...nodes.map((node) => Number(node.y || 0) + nodeSize(node).height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function canvasSize() {
  if (!state.project.nodes.length) {
    return { width: 1200, height: 800 };
  }
  const right = Math.max(...state.project.nodes.map((node) => Number(node.x || 0) + nodeSize(node).width));
  const bottom = Math.max(...state.project.nodes.map((node) => Number(node.y || 0) + nodeSize(node).height));
  return {
    width: Math.max(1280, right + 360),
    height: Math.max(820, bottom + 260),
  };
}

function canvasZoom() {
  return clampZoom(state.project.settings?.zoom || 1);
}

function clampZoom(value) {
  const zoom = Number(value);
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.round(Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, zoom)) * 100) / 100;
}

function nodeSize(node) {
  if (node.type === "rail") {
    return { width: RAIL_WIDTH, height: RAIL_HEIGHT };
  }

  if (isSectionedBlock(node)) {
    return { width: BLOCK_WIDTH, height: BLOCK_HEADER_HEIGHT + blockSupplyRailIds(node).length * BLOCK_SECTION_HEIGHT };
  }

  return { width: NODE_WIDTH, height: NODE_HEIGHT };
}

function hasNodeError(nodeId) {
  return state.calc.errors.some((error) => error.nodeId === nodeId);
}

function emptyResult(nodeId) {
  return {
    nodeId,
    voltage: 0,
    voltages: [0],
    inputPowerW: 0,
    inputCurrentA: 0,
    outputPowerW: 0,
    outputCurrentA: 0,
    selfDissipationW: 0,
    subtreeDissipationW: 0,
    sourceDemands: {},
    supplyDissipations: {},
    supplySections: [],
  };
}

function makeId(prefix) {
  if (window.crypto?.randomUUID) {
    return `${prefix}-${window.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function structuredCloneSafe(value) {
  if (window.structuredClone) {
    return window.structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "powertoy";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttribute(value) {
  return escapeHtml(value);
}
