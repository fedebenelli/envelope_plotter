"use strict";

const { reference, groups, components: defaultComponents } = JSON.parse(document.querySelector("#settings").textContent);
const groupNames = ["Gases", "Intermedios", "Pesados"];
const colors = { Gases: "--teal", Intermedios: "--blue", Pesados: "--purple" };
const groupFor = defaultComponents.map((_, index) => groupNames.find(name => groups[name].includes(index)));
const sum = values => values.reduce((total, value) => total + value, 0);
const normalize = values => {
  const total = sum(values);
  return values.map(value => total > 0 ? value * 100 / total : 0);
};
let components = defaultComponents;
let referenceMolar = normalize(reference);
let customModel = null;
let originalComposition;
const initialWeights = normalize(reference.map((weight, i) => groupFor[i] === "Gases" ? weight : 0));
const initialProfiles = () => Object.fromEntries(groupNames.map(name => [
  name, normalize(groups[name].map(i => reference[i])).map(value => value / 100),
]));

const controls = document.querySelector("#controls");
const shares = document.querySelector("#shares");
const phasePlot = document.querySelector("#phase-plot");
const phaseStatus = document.querySelector("#phase-status");
const criticalValues = document.querySelector("#critical-values");
const plotMessage = document.querySelector("#plot-message");
const reset = document.querySelector("#reset");
const modelFile = document.querySelector("#model-file");
const modelStatus = document.querySelector("#model-status");
const defaultModelButton = document.querySelector("#default-model");
let importController;

let weights = initialWeights.slice();
let profiles = initialProfiles();
let mode = "groups";
let rows = [];
let shareRows = [];
let graphFrame;
let requestTimer;
let requestVersion = 0;
let controller;
let envelopeData;

const pvtForm = document.querySelector("#pvt-form");
const pvtStatus = document.querySelector("#pvt-status");
const pvtResults = document.querySelector("#pvt-results");
const pvtCharts = document.querySelector("#pvt-charts");
const tabs = [...document.querySelectorAll('[role="tab"]')];
let pvtController;
let pvtVersion = 0;
let pvtData;

const format = new Intl.NumberFormat("es", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const detailedFormat = new Intl.NumberFormat("es", { maximumFractionDigits: 4, minimumFractionDigits: 2 });
const kelvinOffset = 273.15;
const toCelsius = kelvin => kelvin - kelvinOffset;

function groupShares(molar) {
  return Object.fromEntries(groupNames.map(name => [
    name, sum(groups[name].map(i => molar[i])),
  ]));
}

function rememberProfiles() {
  for (const name of groupNames) {
    const values = groups[name].map(i => weights[i]);
    const total = sum(values);
    if (total > 0) profiles[name] = values.map(value => value / total);
  }
}

function setValue(key, value) {
  if (mode === "individual") {
    weights[key] = value;
    if (!customModel) rememberProfiles();
    return;
  }

  const amounts = groupShares(normalize(weights));
  const other = key === "Intermedios" ? "Pesados" : "Intermedios";
  amounts[key] = Math.min(value, Math.max(0, 100 - amounts[other]));
  amounts.Gases = Math.max(0, 100 - amounts.Intermedios - amounts.Pesados);

  for (const name of groupNames) {
    groups[name].forEach((i, j) => {
      weights[i] = Math.min(100, amounts[name] * profiles[name][j]);
    });
  }
}

function createSlider(label, key, group, individual) {
  const row = document.createElement("div");
  row.className = "slider-row";
  row.innerHTML = `
    <div class="slider-top">
      <label></label>
      ${individual ? '<output class="slider-molar"></output>' : ""}
      <div class="number-box">
        <input type="number" min="0" max="100" step="any" inputmode="decimal">
        ${individual ? "" : '<span aria-hidden="true">%</span>'}
      </div>
    </div>
    <input type="range" min="0" max="100" step="${individual ? "0.01" : "0.1"}">
  `;
  const numeric = row.querySelector('input[type="number"]');
  const slider = row.querySelector('input[type="range"]');
  const title = row.querySelector("label");
  slider.id = `slider-${key}`;
  slider.style.setProperty("--accent", `var(${colors[group]})`);
  title.htmlFor = slider.id;
  title.textContent = label;
  numeric.setAttribute("aria-label", individual ? `Peso de ${label}` : `Porcentaje molar de ${label}`);
  const molar = row.querySelector(".slider-molar");
  if (molar) {
    molar.id = `molar-${key}`;
    slider.setAttribute("aria-describedby", molar.id);
  }

  slider.addEventListener("input", () => {
    setValue(key, slider.valueAsNumber);
    updateComposition();
    invalidateRequest("Editando composición…");
  });
  slider.addEventListener("change", scheduleEnvelope);
  numeric.addEventListener("change", () => {
    const value = numeric.valueAsNumber;
    if (!Number.isFinite(value)) {
      updateComposition();
      return;
    }
    setValue(key, Math.min(100, Math.max(0, value)));
    updateComposition();
    scheduleEnvelope();
  });
  numeric.addEventListener("keydown", event => {
    if (event.key === "Enter") numeric.blur();
  });
  return { row, slider, numeric, molar, key };
}

function renderControls() {
  controls.replaceChildren();
  rows = [];
  document.querySelector("#mode-help").textContent = mode === "groups"
    ? "Ajusta Intermedios y Pesados. Los gases completan el porcentaje restante."
    : "Edita el peso de cada componente. La mezcla se normaliza a 100 % molar.";

  if (customModel) {
    components.forEach((name, index) => {
      const entry = createSlider(name, index, "Gases", true);
      rows.push(entry);
      controls.append(entry.row);
    });
  } else if (mode === "groups") {
    for (const name of groupNames.slice(1)) {
      const entry = createSlider(name, name, name, false);
      rows.push(entry);
      controls.append(entry.row);
    }
  } else {
    for (const name of groupNames) {
      const section = document.createElement("details");
      section.open = name === "Gases";
      const title = document.createElement("summary");
      title.textContent = name;
      section.append(title);
      for (const index of groups[name]) {
        const entry = createSlider(components[index], index, name, true);
        rows.push(entry);
        section.append(entry.row);
      }
      controls.append(section);
    }
  }
  updateComposition();
}

function renderShares() {
  const bar = document.createElement("div");
  bar.className = "share-bar";
  bar.setAttribute("aria-hidden", "true");
  shares.append(bar);
  shareRows = groupNames.map(name => {
    const segment = document.createElement("i");
    segment.style.background = `var(${colors[name]})`;
    bar.append(segment);
    const stat = document.createElement("div");
    stat.className = "share-stat";
    const label = document.createElement("span");
    const swatch = document.createElement("i");
    swatch.style.background = `var(${colors[name]})`;
    label.append(swatch, name);
    const value = document.createElement("output");
    stat.append(label, value);
    shares.append(stat);
    return { segment, value, name };
  });
}

function updateComposition() {
  const molar = normalize(weights);
  const amounts = customModel ? {} : groupShares(molar);
  for (const { slider, numeric, molar: readout, key } of rows) {
    const value = mode === "groups" ? amounts[key] : weights[key];
    const rounded = Number(value.toFixed(6));
    slider.value = rounded;
    slider.style.setProperty("--fill", `${rounded}%`);
    slider.setAttribute("aria-valuetext", mode === "groups"
      ? `${format.format(value)} % molar` : `${detailedFormat.format(value)} de peso`);
    numeric.value = rounded;
    if (readout) readout.textContent = `${detailedFormat.format(molar[key])} % mol`;
  }
  if (!customModel) {
    for (const { segment, value, name } of shareRows) {
      segment.style.width = `${amounts[name]}%`;
      value.textContent = `${format.format(amounts[name])} %`;
    }
  }
  cancelAnimationFrame(graphFrame);
  graphFrame = requestAnimationFrame(() => drawComposition(molar));
}

function plotStyle() {
  const style = getComputedStyle(document.documentElement);
  const color = name => style.getPropertyValue(name).trim();
  return {
    color,
    layout: {
      autosize: true,
      paper_bgcolor: "transparent",
      plot_bgcolor: "transparent",
      font: { family: "Inter, system-ui, sans-serif", size: 12, color: color("--muted") },
      hoverlabel: { bgcolor: color("--tooltip"), bordercolor: color("--axis"), font: { color: color("--text") } },
      showlegend: false,
    },
    axis: {
      gridcolor: color("--grid"),
      zeroline: false,
      linecolor: color("--axis"),
      showline: true,
      automargin: true,
      ticks: "outside",
      tickcolor: color("--axis"),
    },
  };
}
const config = { responsive: true, displayModeBar: false, scrollZoom: false };

function drawComposition(molar) {
  const { color, layout, axis } = plotStyle();
  const bars = {
    type: "bar", x: components, y: molar,
    marker: { color: customModel ? color("--teal") : groupFor.map(name => color(colors[name])) },
    width: 0.55,
    hovertemplate: "%{x}<br>%{y:.4f} % molar<extra></extra>",
  };
  const markers = {
    type: "scatter", mode: "markers", x: components, y: referenceMolar,
    marker: { symbol: "line-ew", size: 12, line: { color: color("--reference"), width: 2 } },
    hovertemplate: "%{x}<br>Referencia: %{y:.4f} % molar<extra></extra>",
  };
  const narrow = document.querySelector("#composition-plot").clientWidth < 530;
  Plotly.react("composition-plot", [bars, markers], {
    ...layout,
    margin: { l: 49, t: 9, r: 14, b: 38 },
    xaxis: { ...axis, showgrid: false, type: "category", tickangle: narrow ? -55 : -30 },
    yaxis: { ...axis, title: { text: "% molar" }, rangemode: "tozero" },
    dragmode: false,
  }, config);
}

function drawPhase(data) {
  const { color, layout, axis } = plotStyle();
  const traces = [];
  const branches = [
    { kind: "liquid", label: "Burbuja", color: color("--teal") },
    { kind: "vapor", label: "Rocío", color: color("--orange") },
  ];

  if (data) {
    for (const { kind, label, color } of branches) {
      const selected = data.curve.map((point, index) => {
        // La muestra compartida enlaza los dos colores en el cambio de rama.
        const joinsPrevious = index > 0 && data.kinds[index - 1] === kind;
        return data.kinds[index] === kind || joinsPrevious ? point : null;
      });
      if (!selected.some(Boolean)) continue;
      traces.push({
        type: "scatter", mode: "lines",
        x: selected.map(point => point ? toCelsius(point[0]) : null),
        y: selected.map(point => point?.[1] ?? null),
        line: { color, width: 3 }, name: label,
        hovertemplate: "%{x:.1f} °C · %{y:.2f} bar<extra>%{fullData.name}</extra>",
      });
    }
    if (data.critical.length) {
      traces.push({
        type: "scatter", mode: "markers", name: "Crítico",
        x: data.critical.map(point => toCelsius(point[0])), y: data.critical.map(point => point[1]),
        marker: { color: color("--text"), size: 10, symbol: "diamond", line: { color: color("--panel"), width: 1.5 } },
        hovertemplate: "%{x:.1f} °C · %{y:.2f} bar<extra>Crítico</extra>",
      });
    }
  }
  const points = data ? [...data.curve.filter(Boolean), ...data.critical] : [];
  const temperature = points.map(point => toCelsius(point[0]));
  const pressure = points.map(point => point[1]);
  const isotherm = data && pvtData;
  const isothermTemperature = isotherm ? toCelsius(isotherm.temperature) : null;
  if (isotherm) {
    temperature.push(isothermTemperature);
    if (isotherm.saturation !== null) {
      pressure.push(isotherm.saturation);
      traces.push({
        type: "scatter", mode: "markers", name: "Saturación PVT",
        x: [isothermTemperature], y: [isotherm.saturation],
        marker: { color: color("--blue"), symbol: "circle-open", size: 13, line: { width: 2 } },
        hovertemplate: "%{x:.2f} °C · %{y:.2f} bar<extra>Saturación PVT</extra>",
      });
    }
  }
  const axisRange = (values, lowerBound) => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const padding = Math.max(0.01, (max - min) * 0.045);
    return [Math.max(lowerBound, min - padding), max + padding];
  };
  return Plotly.react(phasePlot, traces, {
    ...layout,
    shapes: isotherm ? [{
      type: "line", x0: isothermTemperature, x1: isothermTemperature,
      yref: "paper", y0: 0, y1: 1, line: { color: color("--blue"), dash: "dot", width: 1.5 },
    }] : [],
    margin: { l: 54, t: 14, r: 16, b: 51 },
    xaxis: {
      ...axis, title: { text: "Temperatura (°C)" }, visible: Boolean(data),
      range: data ? axisRange(temperature, -kelvinOffset) : undefined,
    },
    yaxis: {
      ...axis, title: { text: "Presión (bar)" }, visible: Boolean(data),
      range: data ? axisRange(pressure, 0) : undefined,
    },
    dragmode: "zoom",
  }, { ...config, doubleClick: "reset" });
}

function invalidateRequest(status) {
  requestVersion++;
  clearTimeout(requestTimer);
  controller?.abort();
  envelopeData = null;
  invalidatePvt();
  phasePlot.style.opacity = "0.45";
  phaseStatus.textContent = status;
  criticalValues.textContent = "";
  plotMessage.hidden = true;
}

function scheduleEnvelope() {
  invalidateRequest("Calculando envolvente…");
  const version = requestVersion;
  const values = weights.slice();
  requestTimer = setTimeout(() => {
    calculateEnvelope(values, version);
    if (!pvtForm.closest("[role=tabpanel]").hidden && pvtForm.checkValidity()) calculatePvt();
  }, 180);
}

async function calculateEnvelope(values, version) {
  try {
    if (values.filter(value => value > 0).length < 2) {
      throw new Error("Añade al menos dos componentes con peso positivo para calcular la envolvente.");
    }

    controller = new AbortController();
    const response = await fetch("./api/envelope", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ weights: values, model: customModel }),
      signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "No se pudo calcular la envolvente.");
    if (version !== requestVersion) return;
    envelopeData = data;
    await drawPhase(data);
    if (version !== requestVersion) return;

    phasePlot.style.opacity = "1";
    phaseStatus.textContent = "Envolvente actualizada";
    const critical = data.critical;
    if (critical.length === 1) {
      criticalValues.textContent = `Crítico · ${format.format(toCelsius(critical[0][0]))} °C · ${format.format(critical[0][1])} bar`;
    } else if (critical.length > 1) {
      criticalValues.textContent = `${critical.length} puntos críticos`;
    }
  } catch (error) {
    if (version !== requestVersion || error.name === "AbortError") return;
    await drawPhase(null);
    if (version !== requestVersion) return;
    phaseStatus.textContent = "Envolvente no disponible";
    plotMessage.textContent = error instanceof SyntaxError || error instanceof TypeError
      ? "No se pudo conectar con el cálculo. Vuelve a ajustar la composición para reintentar."
      : error.message;
    plotMessage.hidden = false;
  }
}

const pvtMetrics = {
  relative_volume: ["Volumen relativo", "V / Vref", "--teal"],
  liquid_percent: ["Volumen de líquido", "% del volumen total", "--blue"],
  z_factor: ["Factor de compresibilidad", "Z total", "--orange"],
  produced_percent: ["Gas acumulado retirado", "% molar de la carga inicial", "--teal"],
  gas_z: ["Factor de compresibilidad del gas", "Z del gas", "--orange"],
};
const pvtAssays = {
  CCE: ["Expansión a composición constante", ["relative_volume", "liquid_percent", "z_factor"]],
  DL: ["Liberación diferencial", ["liquid_percent", "produced_percent", "gas_z"]],
  CVD: ["Agotamiento a volumen constante", ["liquid_percent", "produced_percent", "gas_z"]],
};

function invalidatePvt() {
  pvtVersion++;
  pvtController?.abort();
  pvtController = null;
  pvtData = null;
  pvtResults.hidden = true;
  pvtStatus.textContent = "Calcula los ensayos para las condiciones actuales.";
}

function drawPvt(data) {
  const { color, layout, axis } = plotStyle();
  const summary = document.querySelector("#pvt-summary");
  const saturationLabel = { bubble: "Burbuja", dew: "Rocío", critical: "Crítico" }[data.kind];
  const items = [
    ["Fluido estimado", data.fluid],
    ["Saturación", saturationLabel
      ? `${saturationLabel} · ${format.format(data.saturation)} bar`
      : "Sin cruce con la envolvente"],
    ["Cricondenterma estimada", `${format.format(toCelsius(data.cricondentherm))} °C`],
    ["Líquido en superficie", `${detailedFormat.format(data.surface_liquid_percent)} % vol.`],
  ];
  if (data.standard_gor !== null) items.push(["GOR a 15 °C y 1,01325 bar", `${format.format(data.standard_gor)} L/L`]);
  summary.replaceChildren(...items.map(([label, value]) => {
    const item = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    item.append(term, description);
    return item;
  }));
  document.querySelector("#pvt-criteria").textContent = data.standard_gor !== null
    ? "Para una isoterma de burbuja, se estima petróleo volátil a partir de 178,1 L/L de GOR a condiciones estándar."
    : "";

  for (const chart of pvtCharts.querySelectorAll(".pvt-plot")) Plotly.purge(chart);
  pvtCharts.replaceChildren();
  pvtResults.hidden = false;
  for (const [code, assay] of Object.entries(data.assays)) {
    const [title, metrics] = pvtAssays[code];
    const section = document.createElement("section");
    section.className = "pvt-assay";
    const heading = document.createElement("h3");
    heading.textContent = `${code} · ${title}`;
    section.append(heading);
    const note = document.createElement("p");
    note.textContent = {
      CCE: data.saturation === null
        ? "Vref es el volumen a la presión máxima."
        : "Vref es el volumen a la presión de saturación.",
      DL: "Se retira todo el gas liberado en cada etapa. El volumen líquido se refiere al volumen a la presión de burbuja.",
      CVD: "Se retira el gas necesario para recuperar el volumen inicial de la celda.",
    }[code];
    section.append(note);
    if (assay.error) {
      const warning = document.createElement("p");
      warning.className = "pvt-warning";
      warning.textContent = `Ensayo parcial. ${assay.error}`;
      section.append(warning);
    }
    const grid = document.createElement("div");
    grid.className = "pvt-grid";
    section.append(grid);
    pvtCharts.append(section);

    const charts = [];
    for (const key of metrics) {
      if (key === "liquid_percent" && code === "CCE" && data.saturation === null) continue;
      if (!assay.rows.some(row => row[key] != null)) continue;
      const chart = document.createElement("div");
      chart.className = "pvt-plot";
      chart.setAttribute("aria-label", `${code} · ${pvtMetrics[key][0]}`);
      grid.append(chart);
      charts.push({ chart, key });
    }

    // Plotly mide cada tarjeta al iniciar. Completar la grilla fija primero su ancho.
    for (const { chart, key } of charts) {
      const [title, defaultUnit, stroke] = pvtMetrics[key];
      const unit = key === "liquid_percent" && code !== "CCE"
        ? (code === "CVD" ? "% del volumen de celda" : "% del volumen a burbuja") : defaultUnit;
      Plotly.newPlot(chart, [{
        type: "scatter", mode: "lines+markers", name: title,
        x: assay.rows.map(row => row.pressure), y: assay.rows.map(row => row[key]),
        line: { width: 2.5, color: color(stroke) }, marker: { size: 5 },
        hovertemplate: "%{x:.2f} bar · %{y:.4g}<extra>%{fullData.name}</extra>",
      }], {
        ...layout,
        title: { text: title, font: { size: 14, color: color("--text") } },
        margin: { l: 48, t: 44, r: 14, b: 42 },
        xaxis: { ...axis, title: { text: "Presión (bar)" }, autorange: "reversed" },
        yaxis: { ...axis, title: { text: unit } },
      }, config);
    }
  }
}

async function calculatePvt() {
  invalidatePvt();
  const version = pvtVersion;
  const read = id => document.getElementById(id).valueAsNumber;
  const kelvin = id => Number((read(id) + kelvinOffset).toFixed(8));
  const payload = {
    weights: weights.slice(),
    model: customModel,
    temperature: kelvin("reservoir-temperature"),
    surface_temperature: kelvin("surface-temperature"),
    surface_pressure: read("surface-pressure"),
    pressure_max: read("pressure-max"),
    pressure_min: read("pressure-min"),
  };
  pvtStatus.textContent = "Calculando ensayos PVT…";
  pvtController = new AbortController();
  try {
    const response = await fetch("./api/pvt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: pvtController.signal,
    });
    const data = await response.json();
    if (version !== pvtVersion) return;
    if (!response.ok) throw new Error(data.error || "No se pudieron calcular los ensayos.");
    pvtData = data;
    pvtStatus.textContent = `Ensayos a ${format.format(toCelsius(data.temperature))} °C`;
    if (tabs[1].getAttribute("aria-selected") === "true") drawPvt(data);
    else if (envelopeData) drawPhase(envelopeData);
  } catch (error) {
    if (version !== pvtVersion || error.name === "AbortError") return;
    pvtStatus.textContent = error instanceof SyntaxError || error instanceof TypeError
      ? "No se pudo conectar con el cálculo. Vuelve a intentarlo." : error.message;
  } finally {
    if (version === pvtVersion) pvtController = null;
  }
}

function selectTab(selected) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute("aria-selected", active);
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
  }
  if (selected === tabs[0]) {
    if (envelopeData) drawPhase(envelopeData);
  } else if (pvtData) {
    if (pvtResults.hidden) drawPvt(pvtData);
    else for (const chart of pvtCharts.querySelectorAll(".pvt-plot")) Plotly.Plots.resize(chart);
  } else if (!pvtController && pvtForm.checkValidity()) {
    calculatePvt();
  }
}

tabs.forEach(tab => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    const other = tab === tabs[0] ? tabs[1] : tabs[0];
    const next = { ArrowLeft: other, ArrowRight: other, Home: tabs[0], End: tabs[1] }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTab(next);
    next.focus();
  });
});
pvtForm.addEventListener("input", invalidatePvt);
pvtForm.addEventListener("submit", event => {
  event.preventDefault();
  calculatePvt();
});

document.querySelectorAll('input[name="mode"]').forEach(input => {
  input.addEventListener("change", () => {
    mode = input.value;
    renderControls();
  });
});

reset.addEventListener("click", () => {
  weights = (customModel ? referenceMolar : initialWeights).slice();
  if (!customModel) profiles = initialProfiles();
  updateComposition();
  scheduleEnvelope();
});

function renderModel(fileName) {
  const imported = Boolean(customModel);
  const label = imported ? fileName : "Modelo integrado";
  document.querySelector("#active-model").textContent = `${label} · ${components.length} componentes`;
  document.querySelector("#composition-mode").hidden = imported;
  defaultModelButton.hidden = !imported;
  shares.hidden = imported;
  controls.classList.toggle("imported-controls", imported);
  reset.textContent = imported ? "Restaurar composición del Excel" : "Restaurar solo gases";
  renderControls();
  scheduleEnvelope();
}

document.querySelector("#upload-model").addEventListener("click", () => modelFile.click());
modelFile.addEventListener("change", async () => {
  const file = modelFile.files[0];
  modelFile.value = "";
  if (!file) return;
  importController?.abort();
  const upload = new AbortController();
  importController = upload;
  delete modelStatus.dataset.error;
  modelStatus.textContent = "Leyendo modelo Excel…";
  try {
    const form = new FormData();
    form.append("file", file);
    const response = await fetch("./api/model", { method: "POST", body: form, signal: upload.signal });
    const data = await response.json();
    if (importController !== upload) return;
    if (!response.ok) throw new Error(data.error || "No se pudo cargar el modelo Excel.");
    originalComposition ??= { weights, profiles, mode };
    customModel = data.model;
    components = customModel.components.map(component => component.nombre);
    referenceMolar = normalize(customModel.components.map(component => component.z));
    weights = referenceMolar.slice();
    mode = "individual";
    modelStatus.textContent = "Modelo cargado.";
    renderModel(file.name);
  } catch (error) {
    if (importController !== upload || error.name === "AbortError") return;
    modelStatus.dataset.error = "";
    modelStatus.textContent = error instanceof SyntaxError || error instanceof TypeError
      ? "No se pudo conectar con la carga de modelos. Vuelve a intentarlo." : error.message;
  } finally {
    if (importController === upload) importController = null;
  }
});

defaultModelButton.addEventListener("click", () => {
  importController?.abort();
  importController = null;
  ({ weights, profiles, mode } = originalComposition);
  originalComposition = null;
  customModel = null;
  components = defaultComponents;
  referenceMolar = normalize(reference);
  modelStatus.textContent = "";
  delete modelStatus.dataset.error;
  renderModel();
  document.querySelector("#upload-model").focus();
});

const themeChoice = document.querySelector("#theme");
const updateThemeColor = () => document.querySelector('meta[name="theme-color"]')
  .setAttribute("content", plotStyle().color("--bg"));
themeChoice.value = document.documentElement.dataset.theme || "dark";
updateThemeColor();
themeChoice.addEventListener("change", () => {
  const theme = themeChoice.value;
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("laboratorio-tema", theme);
  } catch {}
  updateThemeColor();
  updateComposition();
  if (tabs[0].getAttribute("aria-selected") === "true") drawPhase(envelopeData);
  if (!pvtData) return;
  if (tabs[1].getAttribute("aria-selected") === "true") drawPvt(pvtData);
  else pvtResults.hidden = true;
});

renderShares();
renderControls();
scheduleEnvelope();
