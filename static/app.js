"use strict";

const { reference, groups, components } = JSON.parse(document.querySelector("#settings").textContent);
const groupNames = ["Gases", "Intermedios", "Pesados"];
const colors = { Gases: "#56e4cb", Intermedios: "#82a7ff", Pesados: "#c49cf7" };
const groupFor = components.map((_, index) => groupNames.find(name => groups[name].includes(index)));
const sum = values => values.reduce((total, value) => total + value, 0);
const normalize = values => {
  const total = sum(values);
  return values.map(value => total > 0 ? value * 100 / total : 0);
};
const referenceMolar = normalize(reference);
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

let weights = initialWeights.slice();
let profiles = initialProfiles();
let mode = "groups";
let rows = [];
let shareRows = [];
let graphFrame;
let requestTimer;
let requestVersion = 0;
let controller;

const format = new Intl.NumberFormat("es", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const detailedFormat = new Intl.NumberFormat("es", { maximumFractionDigits: 4, minimumFractionDigits: 2 });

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
    rememberProfiles();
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
  slider.style.setProperty("--accent", colors[group]);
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

  if (mode === "groups") {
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
    segment.style.background = colors[name];
    bar.append(segment);
    const stat = document.createElement("div");
    stat.className = "share-stat";
    const label = document.createElement("span");
    const swatch = document.createElement("i");
    swatch.style.background = colors[name];
    label.append(swatch, name);
    const value = document.createElement("output");
    stat.append(label, value);
    shares.append(stat);
    return { segment, value, name };
  });
}

function updateComposition() {
  const molar = normalize(weights);
  const amounts = groupShares(molar);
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
  for (const { segment, value, name } of shareRows) {
    segment.style.width = `${amounts[name]}%`;
    value.textContent = `${format.format(amounts[name])} %`;
  }
  cancelAnimationFrame(graphFrame);
  graphFrame = requestAnimationFrame(() => drawComposition(molar));
}

const layout = {
  autosize: true,
  paper_bgcolor: "transparent",
  plot_bgcolor: "transparent",
  font: { family: "Inter, system-ui, sans-serif", size: 12, color: "#a3b3c8" },
  hoverlabel: { bgcolor: "#182638", bordercolor: "#36506b", font: { color: "#eef4fa" } },
  showlegend: false,
};
const axis = {
  gridcolor: "#243143",
  zeroline: false,
  linecolor: "#36475b",
  showline: true,
  automargin: true,
  ticks: "outside",
  tickcolor: "#36475b",
};
const config = { responsive: true, displayModeBar: false, scrollZoom: false };

function drawComposition(molar) {
  const bars = {
    type: "bar", x: components, y: molar,
    marker: { color: groupFor.map(name => colors[name]) },
    width: 0.55,
    hovertemplate: "%{x}<br>%{y:.4f} % molar<extra></extra>",
  };
  const markers = {
    type: "scatter", mode: "markers", x: components, y: referenceMolar,
    marker: { symbol: "line-ew", size: 12, line: { color: "#d5e1ee", width: 2 } },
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
  const traces = [];
  const branches = [
    { kind: "liquid", label: "Burbuja", color: "#56e4cb" },
    { kind: "vapor", label: "Rocío", color: "#ffbb78" },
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
        x: selected.map(point => point?.[0] ?? null), y: selected.map(point => point?.[1] ?? null),
        line: { color, width: 3 }, name: label,
        hovertemplate: "%{x:.1f} K · %{y:.2f} bar<extra>%{fullData.name}</extra>",
      });
    }
    if (data.critical.length) {
      traces.push({
        type: "scatter", mode: "markers", name: "Crítico",
        x: data.critical.map(point => point[0]), y: data.critical.map(point => point[1]),
        marker: { color: "#eef4fa", size: 10, symbol: "diamond", line: { color: "#111a28", width: 1.5 } },
        hovertemplate: "%{x:.1f} K · %{y:.2f} bar<extra>Crítico</extra>",
      });
    }
  }
  const points = data ? [...data.curve.filter(Boolean), ...data.critical] : [];
  const temperature = points.map(point => point[0]);
  const pressure = points.map(point => point[1]);
  const axisRange = values => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const padding = Math.max(0.01, (max - min) * 0.045);
    return [Math.max(0, min - padding), max + padding];
  };
  return Plotly.react(phasePlot, traces, {
    ...layout,
    margin: { l: 54, t: 14, r: 16, b: 51 },
    xaxis: {
      ...axis, title: { text: "Temperatura (K)" }, visible: Boolean(data),
      range: data ? axisRange(temperature) : undefined,
    },
    yaxis: {
      ...axis, title: { text: "Presión (bar)" }, visible: Boolean(data),
      range: data ? axisRange(pressure) : undefined,
    },
    dragmode: "zoom",
  }, { ...config, doubleClick: "reset" });
}

function invalidateRequest(status) {
  requestVersion++;
  clearTimeout(requestTimer);
  controller?.abort();
  phasePlot.style.opacity = "0.45";
  phaseStatus.textContent = status;
  criticalValues.textContent = "";
  plotMessage.hidden = true;
}

function scheduleEnvelope() {
  invalidateRequest("Calculando envolvente…");
  const version = requestVersion;
  const values = weights.slice();
  requestTimer = setTimeout(() => calculateEnvelope(values, version), 180);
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
      body: JSON.stringify({ weights: values }),
      signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "No se pudo calcular la envolvente.");
    if (version !== requestVersion) return;
    await drawPhase(data);
    if (version !== requestVersion) return;

    phasePlot.style.opacity = "1";
    phaseStatus.textContent = "Envolvente actualizada";
    const critical = data.critical;
    if (critical.length === 1) {
      criticalValues.textContent = `Crítico · ${format.format(critical[0][0])} K · ${format.format(critical[0][1])} bar`;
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

document.querySelectorAll('input[name="mode"]').forEach(input => {
  input.addEventListener("change", () => {
    mode = input.value;
    renderControls();
  });
});

document.querySelector("#reset").addEventListener("click", () => {
  weights = initialWeights.slice();
  profiles = initialProfiles();
  updateComposition();
  scheduleEnvelope();
});

renderShares();
renderControls();
scheduleEnvelope();
