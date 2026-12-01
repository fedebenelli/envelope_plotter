"""Modelo Peng–Robinson 78 con regla QMR y cálculo de envolventes P–T."""

from dataclasses import dataclass
from functools import lru_cache
from threading import Lock

import numpy as np
from yaeos import QMR, PengRobinson78

# ---------------------------------------------------------------------------
# Propiedades críticas y acentricidad de los 14 componentes
# ---------------------------------------------------------------------------
tc_full = [
    126.2, 304.2, 190.6, 305.4, 369.8,
    408.1, 425.2, 460.4, 469.6, 507.4,
    691.81, 956.77, 1118.6, 1325.03,
]
pc_full = [
    33.94, 73.76, 46.0, 48.84, 42.46,
    36.48, 38.0, 33.84, 33.74, 29.69,
    19.46, 13.08, 10.66, 10.28,
]
w_full = [
    0.04, 0.225, 0.008, 0.098, 0.152,
    0.176, 0.193, 0.227, 0.251, 0.296,
    0.68, 1.208, 0.949, 0.182,
]

names = [
    "N2", "CO2", "C1", "C2", "C3",
    "iC4", "nC4", "iC5", "nC5", "C6",
    "C7-C25", "C26-C49", "C50-64PN", "C65-C80PN",
]

nc_full = len(tc_full)
kij_full = np.zeros((nc_full, nc_full))
lij_full = np.zeros((nc_full, nc_full))

kij_full[0, :] = [
    0.0, -0.032, 0.028, 0.041, 0.076, 0.094, 0.07, 0.087,
    0.088, 0.08, 0.08, 0.08, 0.08, 0.08,
]
kij_full[1, :] = [
    -0.032, 0.0, 0.12, 0.12, 0.12, 0.12, 0.12, 0.12,
    0.12, 0.12, 0.1, 0.1, 0.1, 0.1,
]
for _i in range(2, 14):
    kij_full[_i, 1] = 0.12 if _i <= 9 else 0.1
kij_full[2:10, 0] = [0.028, 0.041, 0.076, 0.094, 0.07, 0.087, 0.088, 0.08]
kij_full[10:14, 0] = 0.08
kij_full[10:14, 1] = 0.1

# ---------------------------------------------------------------------------
# Composición por defecto
# ---------------------------------------------------------------------------
z_default_raw = [
    0.0048, 0.00919, 0.43391, 0.1101, 0.06544,
    0.00789, 0.03787, 0.01279, 0.02248, 0.02698,
    0.22738, 0.03747, 0.0023, 0.00054,
]

# Variables de compatibilidad con app.py
sliders_default = list(z_default_raw)
VISIBLE = list(range(nc_full))
# ---------------------------------------------------------------------------
# Definición de grupos (Gases incluye CO2)
# ---------------------------------------------------------------------------
GROUPS = {
    "Gases": [0, 1, 2, 3, 4, 5, 6],
    "Intermedios": [7, 8, 9, 10],
    "Pesados": [11, 12, 13],
}
GROUPS_INV = {i: g for g, idxs in GROUPS.items() for i in idxs}
GROUP_COLORS = {
    "Gases": "#45b7d1",
    "Intermedios": "#fdcb6e",
    "Pesados": "#6c5ce7",
}
ALL_GROUPS = ["Gases", "Intermedios", "Pesados"]


# ---------------------------------------------------------------------------
# Variantes pre-instanciadas del modelo
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class EOSParameters:
    tc: tuple
    pc: tuple
    omega: tuple
    kij: tuple
    lij: tuple


DEFAULT_EOS = EOSParameters(
    tuple(tc_full), tuple(pc_full), tuple(w_full),
    tuple(map(tuple, kij_full)), tuple(map(tuple, lij_full)),
)


class ModelVariant:
    """Modelo con un subconjunto específico de componentes."""

    def __init__(self, component_indices, eos):
        self.indices = sorted(component_indices)
        self.nc = len(self.indices)
        self.tc = [eos.tc[i] for i in self.indices]
        self.pc = [eos.pc[i] for i in self.indices]
        self.w = [eos.omega[i] for i in self.indices]
        subset = np.ix_(self.indices, self.indices)
        self.kij = np.asarray(eos.kij)[subset]
        self.lij = np.asarray(eos.lij)[subset]
        self.mixrule = QMR(kij=self.kij, lij=self.lij)
        self.model = PengRobinson78(self.tc, self.pc, self.w, mixrule=self.mixrule)

    def extract_z(self, z_full):
        """Extrae y normaliza z para este subconjunto."""
        z_sub = np.array([z_full[i] for i in self.indices], dtype=float)
        total = z_sub.sum()
        if total <= 0:
            return None
        return z_sub / total

    def _try_envelope(self, z_sub, kind, t0):
        """Intenta calcular la envolvente con parámetros dados."""
        try:
            env = self.model.phase_envelope_pt(z_sub, kind=kind, t0=t0, p0=1)
            if env is None or len(env.temperatures) == 0:
                return None
            return {
                "temperatures": np.asarray(env.temperatures, dtype=float).ravel(),
                "pressures": np.asarray(env.pressures, dtype=float).ravel(),
                "kinds": np.asarray(env.main_phases_kinds).ravel(),
                "incipient": env.reference_phase_compositions,
                "critical_t": np.asarray(env.critical_temperatures, dtype=float).ravel(),
                "critical_p": np.asarray(env.critical_pressures, dtype=float).ravel(),
            }
        except Exception:
            return None

    def compute_envelope(self, z_full):
        """Calcula la envolvente con este sub-modelo.

        Si el cálculo inicial (kind="dew", t0=300) da menos de 10 puntos,
        prueba con kind="bubble" (t0: 100-300, paso 25) y luego con
        kind="dew" (t0: 100-1000, paso 25).
        """
        z_sub = self.extract_z(z_full)
        if z_sub is None or np.count_nonzero(z_sub) < 2:
            return None

        # Intento 1: kind="dew", t0=300 (original)
        result = self._try_envelope(z_sub, "dew", 300)
        if result is not None and len(result["temperatures"]) >= 10:
            return result

        # Intento 2: kind="bubble", t0 entre 100 y 300 (paso 25)
        for t0 in range(100, 301, 25):
            result = self._try_envelope(z_sub, "bubble", t0)
            if result is not None and len(result["temperatures"]) >= 10:
                return result

        # Intento 3: kind="dew", t0 entre 100 y 1000 (paso 25)
        for t0 in range(100, 1001, 25):
            result = self._try_envelope(z_sub, "dew", t0)
            if result is not None and len(result["temperatures"]) >= 10:
                return result

        # Si nada funcionó, devolver el último resultado (aunque sea < 10 puntos)
        # o None si nunca se pudo calcular
        return result if result is not None else None


_SOLVER_LOCK = Lock()


@lru_cache(maxsize=16)
def _variant(indices, eos):
    return ModelVariant(indices, eos)


@lru_cache(maxsize=128)
def _envelope_cached(z_key, eos):
    indices = tuple(i for i, value in enumerate(z_key) if value > 0)
    if len(indices) < 2:
        return None
    return _variant(indices, eos).compute_envelope(z_key)


def compute_envelope(raw, eos=DEFAULT_EOS):
    """Calcula con los componentes presentes y sus parámetros binarios."""
    z = np.asarray(raw, dtype=float)
    total = z.sum()
    if total <= 0:
        return None

    # yaeos administra objetos nativos. Serializar el acceso a las variantes.
    with _SOLVER_LOCK:
        return _envelope_cached(tuple(z / total), eos)


def compute_pvt(raw, temperature, pressure_max, pressure_min, surface_t, surface_p, eos=DEFAULT_EOS):
    """Reutiliza la misma mezcla, envolvente y acceso serializado al EOS."""
    from pvt_model import simulate

    z = np.asarray(raw, dtype=float)
    z = z / z.sum()
    indices = tuple(np.flatnonzero(z))
    with _SOLVER_LOCK:
        envelope = _envelope_cached(tuple(z), eos)
        return simulate(
            _variant(indices, eos).model, z[list(indices)], envelope,
            temperature, pressure_max, pressure_min, surface_t, surface_p,
        )
