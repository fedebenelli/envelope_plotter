"""Importación y validación de modelos PR78–QMR definidos en Excel."""

from io import BytesIO
from zipfile import ZipFile

from openpyxl import load_workbook

from envelope_model import EOSParameters

MAX_COMPONENTS = 30
MAX_INTERACTIONS = MAX_COMPONENTS * (MAX_COMPONENTS - 1) // 2
MAX_UPLOAD_BYTES = 512 * 1024
COMPONENT_COLUMNS = ("nombre", "Tc_K", "Pc_bar", "omega", "z")
INTERACTION_COLUMNS = ("componente_1", "componente_2", "kij", "lij")


class ModelError(ValueError):
    """El archivo o la definición del modelo no cumple el formato."""


def number(value, minimum, maximum, label):
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise ModelError(f"{label} debe ser un número entre {minimum:g} y {maximum:g}.")
    return float(value)


def validate_model(data):
    """Valida el formato común a la importación y a las solicitudes de cálculo."""
    if not isinstance(data, dict):
        raise ModelError("Modelo Excel inválido.")
    components = data.get("components")
    interactions = data.get("interactions", [])
    if not isinstance(components, list) or not 2 <= len(components) <= MAX_COMPONENTS:
        raise ModelError(f"Componentes debe incluir entre 2 y {MAX_COMPONENTS} filas.")
    if not isinstance(interactions, list) or len(interactions) > MAX_INTERACTIONS:
        raise ModelError("La lista de interacciones es inválida o demasiado larga.")

    clean_components = []
    indices = {}
    for line, component in enumerate(components, 1):
        label = f"Componente {line}"
        if not isinstance(component, dict):
            raise ModelError(f"{label} inválido.")
        name = component.get("nombre")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 40:
            raise ModelError(f"{label} debe tener un nombre de 1 a 40 caracteres.")
        name = name.strip()
        if not name.isprintable() or any(char in name for char in "<>"):
            raise ModelError(f"{label} contiene caracteres inválidos en el nombre.")
        key = name.casefold()
        if key in indices:
            raise ModelError(f"El nombre «{name}» está repetido.")
        indices[key] = line - 1
        clean_components.append({
            "nombre": name,
            "Tc_K": number(component.get("Tc_K"), 1, 5000, f"{name}: Tc_K"),
            "Pc_bar": number(component.get("Pc_bar"), 0.01, 5000, f"{name}: Pc_bar"),
            "omega": number(component.get("omega"), -1, 3, f"{name}: omega"),
            "z": number(component.get("z"), 0, 100, f"{name}: z"),
        })
    if sum(component["z"] > 0 for component in clean_components) < 2:
        raise ModelError("La composición de referencia requiere al menos dos valores z positivos.")

    count = len(clean_components)
    kij = [[0.0] * count for _ in range(count)]
    lij = [[0.0] * count for _ in range(count)]
    pairs = set()
    clean_interactions = []
    for line, interaction in enumerate(interactions, 1):
        label = f"Interacción {line}"
        if not isinstance(interaction, dict):
            raise ModelError(f"{label} inválida.")
        names = [interaction.get(column) for column in INTERACTION_COLUMNS[:2]]
        if not all(isinstance(name, str) and name.strip().casefold() in indices for name in names):
            raise ModelError(f"{label} contiene un nombre que no figura en Componentes.")
        i, j = sorted(indices[name.strip().casefold()] for name in names)
        if i == j or (i, j) in pairs:
            raise ModelError(f"{label} repite un par o usa el mismo componente dos veces.")
        pairs.add((i, j))
        k = number(interaction.get("kij"), -2, 1, f"{label}: kij")
        l = interaction.get("lij")
        l = 0.0 if l is None else number(l, -2, 1, f"{label}: lij")
        kij[i][j] = kij[j][i] = k
        lij[i][j] = lij[j][i] = l
        clean_interactions.append({
            "componente_1": clean_components[i]["nombre"],
            "componente_2": clean_components[j]["nombre"],
            "kij": k,
            "lij": l,
        })
    eos = EOSParameters(
        tuple(component["Tc_K"] for component in clean_components),
        tuple(component["Pc_bar"] for component in clean_components),
        tuple(component["omega"] for component in clean_components),
        tuple(map(tuple, kij)),
        tuple(map(tuple, lij)),
    )
    return {"components": clean_components, "interactions": clean_interactions}, eos


def read_sheet(sheet, columns, required_columns):
    sheet.reset_dimensions()
    rows = sheet.iter_rows(max_col=len(columns) + 1)
    header = tuple(cell.value for cell in next(rows, ()))
    required_header = columns[:required_columns] + (None,) * (len(columns) + 1 - required_columns)
    if header not in (columns + (None,), required_header):
        raise ModelError(f"La hoja {sheet.title} debe comenzar con las columnas {', '.join(columns)}.")

    records = []
    for line, row in enumerate(rows, 2):
        if line > 1000:
            raise ModelError(f"La hoja {sheet.title} tiene filas fuera del área de datos (1–1000).")
        values = tuple(cell.value for cell in row)
        if all(value is None for value in values):
            continue
        if any(value is not None and name is None for name, value in zip(header, values)) or any(
            cell.data_type == "f" for cell in row
        ):
            raise ModelError(f"Revisa la fila {line} de {sheet.title}. Usa valores directos en las columnas indicadas.")
        records.append(dict(zip(columns, values)))
    return records


def read_model_excel(content):
    try:
        with ZipFile(BytesIO(content)) as archive:
            entries = archive.infolist()
            if len(entries) > 128 or sum(entry.file_size for entry in entries) > 8 * 1024 * 1024:
                raise ModelError("El archivo Excel contiene demasiados datos.")
        workbook = load_workbook(BytesIO(content), read_only=True, keep_links=False)
        try:
            if "Componentes" not in workbook.sheetnames:
                raise ModelError("Falta la hoja Componentes.")
            components = read_sheet(workbook["Componentes"], COMPONENT_COLUMNS, 5)
            interactions = (
                read_sheet(workbook["Interacciones"], INTERACTION_COLUMNS, 3)
                if "Interacciones" in workbook.sheetnames else []
            )
        finally:
            workbook.close()
    except ModelError:
        raise
    except Exception as exc:
        raise ModelError("No se pudo leer el archivo como un libro .xlsx válido.") from exc
    model, _ = validate_model({"components": components, "interactions": interactions})
    return model
