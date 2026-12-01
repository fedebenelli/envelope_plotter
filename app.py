"""Interfaz web y API de la envolvente P–T y los ensayos PVT."""

from functools import lru_cache
from math import isfinite

from flask import Flask, Response, jsonify, render_template, request
from plotly.offline import get_plotlyjs

import envelope_model as model
from pvt_model import PVTError, STANDARD_P, STANDARD_T

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 8192

COMPONENT_LABELS = [
    "N₂", "CO₂", "C₁", "C₂", "C₃", "iC₄", "nC₄", "iC₅", "nC₅", "C₆",
    "C₇–C₂₅", "C₂₆–C₄₉", "C₅₀–₆₄ PN", "C₆₅–₈₀ PN",
]


@app.get("/")
def index():
    return render_template(
        "index.html",
        settings={
            "reference": model.sliders_default,
            "groups": model.GROUPS,
            "components": COMPONENT_LABELS,
            "surface": {"temperature": round(STANDARD_T - 273.15, 2), "pressure": STANDARD_P},
        },
    )


@lru_cache(maxsize=1)
def plotly_bundle():
    return get_plotlyjs()


@app.get("/plotly.js")
def plotly_js():
    return Response(
        plotly_bundle(), mimetype="application/javascript",
        headers={"Cache-Control": "public, max-age=86400"},
    )


def points(temperatures, pressures):
    return [
        [float(t), float(p)] if isfinite(t) and isfinite(p) and t > 0 and p > 0 else None
        for t, p in zip(temperatures, pressures)
    ]


def read_weights(payload):
    weights = payload.get("weights") if isinstance(payload, dict) else None
    if (
        not isinstance(weights, list)
        or len(weights) != model.nc_full
        or any(type(weight) not in (int, float) or not 0 <= weight <= 100 for weight in weights)
    ):
        return None, (jsonify(error="Ingresa 14 pesos válidos entre 0 y 100."), 400)

    if sum(weight > 0 for weight in weights) < 2:
        return None, (jsonify(error="La envolvente de mezcla requiere al menos dos componentes con peso positivo."), 422)
    return weights, None


@app.post("/api/envelope")
def envelope():
    weights, error = read_weights(request.get_json(silent=True))
    if error:
        return error
    result = model.compute_envelope(weights)
    if result is None:
        return jsonify(error="El modelo no convergió para esta composición."), 422

    curve = points(result["temperatures"], result["pressures"])
    if sum(point is not None for point in curve) < 2:
        return jsonify(error="El modelo no devolvió suficientes puntos para trazar la envolvente."), 422

    return jsonify(
        curve=curve,
        kinds=result["kinds"].tolist(),
        critical=[point for point in points(result["critical_t"], result["critical_p"]) if point],
    )


@app.post("/api/pvt")
def pvt():
    payload = request.get_json(silent=True)
    weights, error = read_weights(payload)
    if error:
        return error

    temperature = payload.get("temperature")
    surface_t = payload.get("surface_temperature", STANDARD_T)
    surface_p = payload.get("surface_pressure", STANDARD_P)
    pressure_max = payload.get("pressure_max")
    pressure_min = payload.get("pressure_min")
    for value, label in ((temperature, "de reservorio"), (surface_t, "de superficie")):
        if type(value) not in (int, float) or not 100 <= value <= 1500:
            return jsonify(error=f"La temperatura {label} debe estar entre 100 y 1500 K."), 400
    for value, label in (
        (surface_p, "de superficie"), (pressure_max, "máxima"), (pressure_min, "mínima"),
    ):
        if value is None and label != "de superficie":
            continue
        if type(value) not in (int, float) or not 0.01 <= value <= 2500:
            return jsonify(error=f"La presión {label} debe estar entre 0,01 y 2500 bar."), 400
    try:
        result = model.compute_pvt(weights, temperature, pressure_max, pressure_min, surface_t, surface_p)
    except PVTError as exc:
        return jsonify(error=str(exc)), 422
    return jsonify(result)
