# Envolvente de fases interactiva

Explorador didáctico de envolventes P–T y ensayos PVT con un modelo integrado de 14 componentes y carga de modelos desde Excel. Usa la ecuación de estado Peng–Robinson 78 y la regla de mezcla QMR, con el cálculo en Python mediante [yaeos](https://pypi.org/project/yaeos/). El selector **Tema** guarda la preferencia claro u oscuro en el navegador.

## Modos de composición

- **Por grupos.** Los controles fijan los porcentajes molares de Intermedios y Pesados. Los Gases completan el total. Cada grupo conserva sus proporciones internas al cambiar su participación.
- **Individual.** Cada componente tiene un deslizador y un campo numérico de peso. Editar un peso deja intactos los demás pesos. La fracción que entra al modelo es `100 × peso / suma de pesos` y aparece junto al control y en el gráfico de composición. Puedes poner cualquier peso en cero.
- Ambos modos editan la misma mezcla. **Restaurar solo gases** vuelve al punto de partida en el modo activo. El trazado P–T se recalcula al soltar un deslizador o confirmar el campo numérico. Se necesitan al menos dos componentes con peso positivo para calcular una envolvente de mezcla. Puede haber mezclas para las que el algoritmo no converge.

## Modelos desde Excel

Descarga el [ejemplo de 10 componentes](static/modelo-ejemplo-10-componentes.xlsx) y súbelo con **Cargar Excel**, en el panel **Composición**. El mismo modelo se aplica al diagrama P–T y a los ensayos PVT. A 100 °C, el ejemplo simula un gas y condensado con una presión de rocío de aproximadamente 319,75 bar.

| Hoja | Columnas en orden | Contenido |
|---|---|---|
| `Componentes` | `nombre`, `Tc_K`, `Pc_bar`, `omega`, `z` | De 2 a 30 componentes con nombres únicos. Temperatura crítica en kelvin, presión crítica en bar, factor acéntrico y peso molar entre 0 y 100. Incluye al menos dos pesos positivos. |
| `Interacciones` (opcional) | `componente_1`, `componente_2`, `kij`, `lij` (opcional) | Cada par aparece una sola vez y se usa simétricamente. Los pares omitidos y los valores `lij` vacíos equivalen a cero. |

Usa un archivo `.xlsx` de hasta 512 KiB con valores directos en las hojas de datos. La app normaliza los pesos a 100 % molar. Puedes editar la composición componente por componente y restaurarla con **Restaurar composición del Excel**. El modelo cargado dura hasta recargar la página. **Volver al modelo integrado** recupera la composición que tenías antes de importar.

## Ensayos PVT

Abre **Ensayos PVT** e ingresa la temperatura de reservorio en °C. La clasificación parte del primer cruce de la isoterma al bajar la presión. La pestaña **Envolvente P–T** marca la isoterma y, si existe, ese punto de saturación.

- **Rocío superior:** gas y condensado, con CCE y CVD.
- **Burbuja:** se estima petróleo negro o volátil mediante el GOR de un flash a 15 °C y 1,01325 bar. El umbral orientativo es 178,1 L/L. Se calculan CCE y DL para petróleo negro, y CCE y CVD para petróleo volátil. Si el flash estándar no deja líquido, se muestra CCE con subtipo indeterminado.
- **Por encima de la cricondenterma:** CCE. El flash a las condiciones de superficie indica gas húmedo cuando aparece líquido y gas seco cuando la fase resultante es gaseosa. Las condiciones de superficie se pueden editar. Con una única raíz del EOS y por debajo de la cricondenterma, se toma Z ≥ 0,5 como criterio de fase gaseosa.

Los límites de presión son opcionales. Por defecto, la CCE con saturación cubre entre 135 % y 10 % de la presión de saturación, dentro de los límites del modelo. Para un gas sin cruce se usan 300 a 10 bar y el volumen a 300 bar como referencia, o el volumen a la presión máxima si se modifica. DL y CVD comienzan en saturación y terminan a la presión mínima. Las curvas de agotamiento informan las etapas calculadas si una etapa posterior falla.

Las curvas son predicciones de equilibrio del modelo PR78–QMR para la mezcla actual. El GOR de clasificación proviene de una sola etapa de flash. [Referencia de clasificación](https://whitson.com/wp-content/uploads/2024/04/20240214-PVT-in-whitson.pdf#page=39) · [Procedimientos de ensayos PVT](https://wiki.whitson.com/phase_behavior/pvt_exp/about_pvt_exp/)

## Ejecución local

Usa Python 3.12.

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m flask --app app run
```

Abre `http://127.0.0.1:5000`.

## Publicación en Render

1. Sube el contenido de este proyecto a un repositorio Git.
2. En Render, crea un **Blueprint** a partir del repositorio. El archivo `render.yaml` configura un servicio web Python en el plan **Free**.
3. Al terminar el despliegue, comparte la URL `onrender.com` del servicio. El primer acceso después de un período de inactividad puede tardar mientras se reactiva la instancia.

Si ya tienes un servicio configurado manualmente, conserva el comando de compilación `pip install -r requirements.txt` y actualiza el comando de inicio a `gunicorn --workers 1 --threads 2 --timeout 90 --bind 0.0.0.0:$PORT app:app`. Usa Python 3.12.14.

`script.py` se conserva como referencia del modelo anterior. La app web usa los 14 componentes de `envelope_model.py`.
