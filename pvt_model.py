"""Ensayos composicionales PVT isotérmicos en K, bar, L y mol."""

from dataclasses import dataclass
from math import isfinite

import numpy as np
from yaeos.constants import R

STANDARD_T = 288.15
STANDARD_P = 1.01325
VOLATILE_GOR = 178.1  # L/L, equivalente aproximadamente a 1000 scf/STB.


class PVTError(ValueError):
    """El ensayo queda fuera del rango o el equilibrio no pudo resolverse."""


@dataclass
class State:
    liquid_moles: float
    gas_moles: float
    liquid_volume: float
    gas_volume: float
    y: np.ndarray

    @property
    def volume(self):
        return self.liquid_volume + self.gas_volume


def single_phase(eos, z, pressure, temperature, phase):
    volume = eos.volume(z, pressure, temperature)
    if not isfinite(volume) or volume <= 0:
        raise PVTError(f"El volumen no convergió a {pressure:.3f} bar.")
    if phase == "auto":
        # Con raíces líquida y vapor distintas, usar la raíz estable del EOS.
        vapor = eos.volume(z, pressure, temperature, root="vapor")
        liquid = eos.volume(z, pressure, temperature, root="liquid")
        if vapor > liquid * (1 + 1e-6):
            phase = "gas" if abs(volume - vapor) < abs(volume - liquid) else "oil"
        else:
            phase = "gas" if pressure * volume / (R * temperature) >= 0.5 else "oil"
    if phase == "oil":
        return State(1.0, 0.0, float(volume), 0.0, z)
    return State(0.0, 1.0, 0.0, float(volume), z)


def equilibrium(eos, z, pressure, temperature, phase, seed=None, expect_split=False):
    """Resuelve el flash y descarta soluciones triviales o sin balance."""
    def split(flash):
        beta, vx, vy = (flash[key] for key in ("beta", "Vx", "Vy"))
        x, y = flash["x"], flash["y"]
        if not (
            0 < beta < 1 and 0 < vx < np.inf and 0 < vy < np.inf
            and np.all(x > 0) and np.all(y > 0)
            and abs(x.sum() - 1) < 1e-6 and abs(y.sum() - 1) < 1e-6
            and np.allclose((1 - beta) * x + beta * y, z, atol=1e-10, rtol=1e-6)
            and np.max(np.abs(x - y)) > 1e-7
        ):
            return None
        # Algunas raíces metastables satisfacen el balance. Verificar igualdad
        # de fugacidades y que la separación reduzca Gibbs frente a la mezcla.
        mu_x = np.log(x) + eos.lnphi_vt(x, vx, temperature)
        mu_y = np.log(y) + eos.lnphi_vt(y, vy, temperature)
        mu_z = np.log(z) + eos.lnphi_pt(z, pressure, temperature)
        if (
            np.max(np.abs(mu_x - mu_y)) < 2e-5
            and np.dot(z, mu_x - mu_z) < 1e-8
        ):
            return State(1 - beta, beta, (1 - beta) * vx, beta * vy, y)
        return None

    state = split(eos.flash_pt(z, pressure, temperature, k0=seed))
    if state is not None:
        return state
    if seed is not None:
        state = split(eos.flash_pt(z, pressure, temperature))
        if state is not None:
            return state

    minimum, _ = eos.stability_analysis(z, pressure, temperature)
    if expect_split or minimum["tm"] < -1e-8:
        w = np.maximum(minimum["w"], 1e-30)
        for k0 in (seed, w / z, z / w):
            state = split(eos.flash_pt_second_order(z, pressure, temperature, k0=k0))
            if state is not None:
                return state
        raise PVTError(f"El equilibrio bifásico no convergió a {pressure:.3f} bar.")
    if not isfinite(minimum["tm"]):
        raise PVTError(f"No se pudo verificar la estabilidad a {pressure:.3f} bar.")
    return single_phase(eos, z, pressure, temperature, phase)


def isotherm(eos, z, envelope, temperature):
    """Cruces de la isoterma, ordenados desde la mayor presión."""
    if envelope is None:
        raise PVTError("Se necesita una envolvente convergida para clasificar el fluido.")

    t, p, kinds, incipient = (envelope[key] for key in (
        "temperatures", "pressures", "kinds", "incipient",
    ))
    valid = np.isfinite(t) & np.isfinite(p) & (t > 0) & (p > 0)
    if valid.sum() < 2:
        raise PVTError("La envolvente tiene pocos puntos válidos para clasificar el fluido.")
    tc, pc = (envelope[key] for key in ("critical_t", "critical_p"))
    critical = [(ct, cp) for ct, cp in zip(tc, pc) if isfinite(ct) and isfinite(cp)]
    crossings = []
    for i in range(len(t) - 1):
        if not (valid[i] and valid[i + 1]):
            continue
        left = (t[i], p[i], incipient[i])
        right = (t[i + 1], p[i + 1], incipient[i + 1])
        segments = [(left, right, kinds[i])]
        if kinds[i] != kinds[i + 1]:
            between = [(ct, cp, z) for ct, cp in critical if min(t[i:i+2]) <= ct <= max(t[i:i+2])]
            split_at = min(between, key=lambda point: abs(point[1] - (p[i] + p[i + 1]) / 2), default=None)
            if split_at is None:
                split_at = ((t[i] + t[i + 1]) / 2, (p[i] + p[i + 1]) / 2, z)
            segments = [(left, split_at, kinds[i]), (split_at, right, kinds[i + 1])]
        for (ta, pa, wa), (tb, pb, wb), kind in segments:
            if kind not in ("liquid", "vapor") or ta == tb or not min(ta, tb) <= temperature <= max(ta, tb):
                continue
            fraction = (temperature - ta) / (tb - ta)
            crossings.append((pa + fraction * (pb - pa), kind, wa + fraction * (wb - wa)))

    peak = int(np.argmax(np.where(valid, t, -np.inf)))
    cricondentherm = float(t[peak])
    # Interpolación local del máximo de T parametrizado por P. Sirve para
    # detectar isotermas casi tangentes entre muestras de la envolvente.
    if 0 < peak < len(t) - 1 and valid[peak - 1:peak + 2].all():
        window = slice(peak - 1, peak + 2)
        offsets = p[window] - p[peak]
        if len(np.unique(offsets)) == 3:
            a, b, c = np.polynomial.polynomial.polyfit(offsets, t[window], 2)
            if c < 0 and offsets.min() < -b / (2 * c) < offsets.max():
                cricondentherm = float(a - b ** 2 / (4 * c))
                if not crossings and t[peak] <= temperature <= cricondentherm:
                    for offset in (-b + np.array([-1, 1]) * np.sqrt(max(0, b*b - 4*c*(a-temperature)))) / (2*c):
                        crossings.append((p[peak] + offset, kinds[peak], incipient[peak]))

    if not crossings:
        traced_peak = valid[:peak].any() and valid[peak + 1:].any()
        if temperature > cricondentherm and critical and traced_peak:
            return [], cricondentherm
        raise PVTError("La envolvente calculada no permite clasificar esta isoterma.")

    crossings.sort(key=lambda item: item[0], reverse=True)
    refined = []
    for guess, phase, w in crossings:
        if not refined:
            match = next((cp for ct, cp in critical if abs(ct - temperature) <= 0.01
                          and abs(cp - guess) <= 0.05 * cp), None)
            if match is not None:
                refined.append((float(match), "critical", None))
                continue
        kind = "bubble" if phase == "liquid" else "dew"
        candidates = []
        for estimate in (None, w):
            sat = eos.saturation_pressure(z, temperature, kind=kind, p0=guess, y0=estimate)
            pressure = sat["P"]
            if (
                isfinite(pressure) and pressure > 0 and abs(pressure - guess) < 0.25 * guess
                and np.all(sat["x"] > 0) and np.all(sat["y"] > 0)
                and np.max(np.abs(sat["x"] - sat["y"])) > 1e-6
            ):
                candidates.append(sat)
        if not candidates:
            if refined:
                continue
            raise PVTError("No se pudo refinar la presión de saturación sobre la isoterma.")
        sat = min(candidates, key=lambda state: abs(state["P"] - guess))
        pressure = sat["P"]
        if all(abs(pressure - existing[0]) > 1e-6 * pressure for existing in refined):
            refined.append((float(pressure), kind, sat["y"] / sat["x"]))
    return sorted(refined, key=lambda item: item[0], reverse=True), cricondentherm


def pressure_schedule(saturation, pressure_max, pressure_min):
    pmax = pressure_max if pressure_max is not None else (
        min(2500.0, 1.35 * saturation) if saturation else 300.0
    )
    pmin = pressure_min if pressure_min is not None else (
        max(0.01, 0.1 * saturation) if saturation else 10.0
    )
    if not pmin < pmax:
        raise PVTError("La presión máxima debe ser mayor que la mínima.")
    if saturation is None:
        return np.geomspace(pmax, pmin, 30), np.array([])
    if not pmin < saturation < pmax:
        raise PVTError(f"El rango de presiones debe incluir la saturación ({saturation:.3f} bar).")
    below = np.geomspace(saturation, pmin, 24)
    return np.r_[np.linspace(pmax, saturation, 9)[:-1], below], below


def cce(eos, z, temperature, pressures, crossings, phase, reference):
    rows = []
    saturation, kind, seed = crossings[0] if crossings else (None, None, None)
    lower = crossings[1][0] if len(crossings) > 1 else None
    if lower is not None:
        # Incluir muestras dentro del intervalo bifásico aunque sea muy angosto.
        extra = np.linspace(saturation, lower, 8)[1:-1]
        pressures = np.unique(np.r_[pressures, extra[extra > pressures[-1]]])[::-1]
    for pressure in pressures:
        if saturation is None or pressure >= saturation:
            state = single_phase(eos, z, pressure, temperature, phase)
        else:
            inside = lower is not None and lower < pressure and kind != "critical"
            fallback = "gas" if kind == "dew" else "auto"
            state = equilibrium(eos, z, pressure, temperature, fallback, seed, inside)
        rows.append({
            "pressure": float(pressure),
            "relative_volume": state.volume / reference,
            "liquid_percent": (
                None if kind == "critical" and pressure >= saturation
                else 100 * state.liquid_volume / state.volume
            ),
            "z_factor": pressure * state.volume / (R * temperature),
        })
    return rows


def depletion(eos, z, temperature, pressures, phase, reference, seed, method):
    feed = z.copy()
    rows = [{
        "pressure": float(pressures[0]), "produced_percent": 0.0,
        "liquid_percent": 100.0 if phase == "oil" else 0.0,
        "gas_z": pressures[0] * reference / (R * temperature) if phase == "gas" else None,
    }]
    error = None
    for pressure in pressures[1:]:
        try:
            moles = float(feed.sum())
            state = equilibrium(eos, feed / moles, pressure, temperature, phase, seed)
            liquid = moles * state.liquid_volume
            gas_moles = moles * state.gas_moles
            gas_volume = moles * state.gas_volume
            gas_z = None
            removed = gas_moles
            if gas_moles > 0:
                gas_molar_volume = gas_volume / gas_moles
                gas_z = pressure * gas_molar_volume / (R * temperature)
            if method == "CVD":
                excess = liquid + gas_volume - reference
                if excess < -1e-7 * reference or liquid > reference * (1 + 1e-7):
                    raise PVTError(f"No se puede mantener el volumen de celda retirando solo gas a {pressure:.3f} bar.")
                removed = min(gas_moles, max(0.0, excess / gas_molar_volume)) if gas_moles else 0.0
            feed = feed - removed * state.y
            if feed.sum() <= 0 or np.any(feed <= 0):
                raise PVTError(f"Se agotó el fluido remanente a {pressure:.3f} bar.")
            rows.append({
                "pressure": float(pressure),
                "liquid_percent": 100 * liquid / reference,
                "produced_percent": 100 * (1 - float(feed.sum())),
                "gas_z": gas_z,
            })
        except PVTError as exc:
            error = str(exc)
            break
    return {"rows": rows, "error": error}


def simulate(eos, z, envelope, temperature, pressure_max, pressure_min, surface_t, surface_p):
    crossings, cricondentherm = isotherm(eos, z, envelope, temperature)
    saturation, kind, seed = crossings[0] if crossings else (None, None, None)
    pressures, below = pressure_schedule(saturation, pressure_max, pressure_min)
    phase = "oil" if kind == "bubble" else "gas"
    surface_phase = "gas" if surface_t > cricondentherm else "auto"
    surface = equilibrium(eos, z, surface_p, surface_t, surface_phase)
    surface_liquid = 100 * surface.liquid_volume / surface.volume
    gor = None
    method = None
    if kind == "critical":
        fluid = "Fluido en el punto crítico"
    elif kind == "dew":
        fluid, method = "Gas y condensado", "CVD"
    elif kind == "bubble":
        stock = surface if (surface_t, surface_p) == (STANDARD_T, STANDARD_P) else (
            equilibrium(eos, z, STANDARD_P, STANDARD_T, "auto")
        )
        if stock.liquid_volume <= 0:
            fluid = "Petróleo · subtipo indeterminado"
        else:
            gor = stock.gas_volume / stock.liquid_volume
            if gor >= VOLATILE_GOR:
                fluid, method = "Petróleo volátil", "CVD"
            else:
                fluid, method = "Petróleo negro", "DL"
    else:
        fluid = "Gas húmedo" if surface_liquid > 0 else "Gas seco"

    reference_pressure = pressures[0] if saturation is None else saturation
    reference = single_phase(eos, z, reference_pressure, temperature, phase).volume
    assays = {"CCE": {"rows": cce(eos, z, temperature, pressures, crossings, phase, reference)}}
    if method:
        assays[method] = depletion(eos, z, temperature, below, phase, reference, seed, method)
    return {
        "fluid": fluid, "temperature": temperature, "saturation": saturation, "kind": kind,
        "cricondentherm": cricondentherm, "surface_liquid_percent": surface_liquid,
        "standard_gor": gor, "assays": assays,
    }
