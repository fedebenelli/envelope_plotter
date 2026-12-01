"""Interfaz web y API de la envolvente P–T."""

from functools import lru_cache
from math import isfinite

from flask import Flask, Response, jsonify, render_template, request
from plotly.offline import get_plotlyjs

import envelope_model as model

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


@app.post("/api/envelope")
def envelope():
    payload = request.get_json(silent=True)
    weights = payload.get("weights") if isinstance(payload, dict) else None
    if (
        not isinstance(weights, list)
        or len(weights) != model.nc_full
        or any(type(weight) not in (int, float) or not 0 <= weight <= 100 for weight in weights)
    ):
        return jsonify(error="Ingresa 14 pesos válidos entre 0 y 100."), 400

    if sum(weight > 0 for weight in weights) < 2:
        return jsonify(error="La envolvente de mezcla requiere al menos dos componentes con peso positivo."), 422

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
