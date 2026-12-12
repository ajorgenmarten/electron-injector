# Arquitectura interna y guía de contribución

Esta guía explica cómo funciona `electron-injector` por dentro para facilitar mantenimiento y contribuciones.

## Índice

- [Objetivo del proyecto](#objetivo-del-proyecto)
- [Estructura del código](#estructura-del-código)
- [Flujo de ejecución (alto nivel)](#flujo-de-ejecución-alto-nivel)
- [Módulos internos](#módulos-internos)
  - [`src/index.ts`](#srcindexts)
  - [`src/keys.ts`](#srckeysts)
  - [`src/types.ts`](#srctypests)
  - [`src/decorators.ts`](#srcdecoratorsts)
  - [`src/container.ts`](#srccontainerts)
  - [`src/application.ts`](#srcapplicationts)
  - [`src/utilities.ts`](#srcutilitiests)
  - [`src/errors.ts`](#srcerrorsts)
  - [`src/debugger.ts`](#srcdebuggerts)
- [Contratos y convenciones internas](#contratos-y-convenciones-internas)
- [Decisiones de diseño actuales](#decisiones-de-diseño-actuales)
- [Limitaciones conocidas / deuda técnica](#limitaciones-conocidas--deuda-técnica)
- [Cómo extender la librería](#cómo-extender-la-librería)
- [Testing y CI](#testing-y-ci)
- [Build y publicación](#build-y-publicación)
- [Guía para contribuir](#guía-para-contribuir)

## Objetivo del proyecto

`electron-injector` aporta una capa ligera sobre `ipcMain` (Electron main process) para:

- registrar handlers IPC mediante decoradores
- resolver dependencias por constructor (DI)
- aplicar guards antes de ejecutar handlers
- validar payloads con DTOs (`class-validator` + `class-transformer`)
- capturar errores con filtros globales

La API está inspirada en NestJS, pero el alcance es deliberadamente pequeño.

## Estructura del código

```text
src/
  index.ts        # API pública (exports)
  application.ts  # Orquestación: registro IPC, guards, params, ejecución, filtros
  container.ts    # Contenedor DI simple
  decorators.ts   # Decoradores y metadata
  utilities.ts    # ExecutionContext, Reflector, helpers de decoradores
  errors.ts       # Errores de la librería
  debugger.ts     # logger (debug)
  keys.ts         # symbols de metadata
  types.ts        # tipos/interfaces públicas
```

Archivos de soporte:

- `tests/` pruebas con `node:test` + mock de `electron`
- `.github/workflows/ci.yml` CI (typecheck + test)
- `tsup.config.ts` build CJS/ESM + dts

## Flujo de ejecución (alto nivel)

1. El consumidor crea la app con `Application.create({ providers, controllers }, validationOptions?)`.
2. El constructor registra los providers en el `Container`.
3. El consumidor registra filtros globales con `useGlobalFilters(...)` (opcional).
4. `bootstrap()`:
   - valida que no se haya ejecutado antes (idempotente)
   - recorre controladores
   - resuelve prefijo y dependencias del controlador
   - instancia el controlador
   - inspecciona métodos del prototipo
   - para cada método con metadata de handler:
     - resuelve guards (controlador + método)
     - construye el canal IPC
     - registra `ipcMain.handle` o `ipcMain.on`
5. Cuando llega un evento IPC:
   - se crea `ExecutionContext`
   - se ejecutan guards
   - se resuelven parámetros (`@Payload`, `@Event`, `@Ctx`, custom)
   - se valida DTO si aplica
   - se ejecuta el handler (soporta Promise/Observable)
   - si ocurre error, se delega a `useFilter()`

## Módulos internos

### `src/index.ts`

Punto de entrada público.

- Importa `reflect-metadata` (side effect necesario para `Reflect.getMetadata/defineMetadata`).
- Reexporta la API pública (Application, decoradores, utilidades, errores, tipos).

Si agregas una nueva API pública, debe exportarse aquí.

### `src/keys.ts`

Define `Symbol`s usados como claves de metadata:

- `CONTROLLER` -> prefijo del controlador
- `INJECTABLE` -> tipo de inyección (`singleton`/`transient`)
- `HANDLER` -> metadata del handler (`{ type, path }`)
- `PARAM` -> mapa/array de parámetros por índice
- `GUARD` -> guards asociados a clase o método
- `FILTER` -> excepciones capturadas por un filtro

Usar symbols evita colisiones con metadata de usuario.

### `src/types.ts`

Tipos e interfaces públicas.

- `Class<T>`: tipo de constructor
- `InjectableType`: `'singleton' | 'transient'`
- `HandlerMetadata`: `{ type: 'invoke' | 'send', path: string }`
- `Provider`: clase o `{ provided, useClass }`
- `CanActivate`: contrato de guards
- `ExceptionFilter`: contrato de filtros
- `ConfigOptions`: providers/controllers para bootstrap

Si cambias estos contratos, revisa README + docs + tests.

### `src/decorators.ts`

Implementa decoradores escribiendo/leyendo metadata con `Reflect`.

#### `@Controller(path)`
- Guarda el prefijo en metadata `CONTROLLER` sobre la clase.

#### `@Injectable(type)`
- Guarda el tipo en metadata `INJECTABLE` sobre la clase.

#### `@OnInvoke(path)` / `@OnSend(path)`
- Guardan `HANDLER` en `descriptor.value` (la función del método).
- Metadata: `{ path, type: 'invoke' | 'send' }`.

#### Parámetros (`@Payload`, `@Event`, `@Ctx`)
- Usan metadata `PARAM` en `(target, propertyKey)`.
- Se almacena un array indexado por posición del parámetro.
- Valores actuales:
  - `'payload'`
  - `'event'`
  - `'ctx'`
  - o una función factory (para `createParamDecorator`)

#### `@UseGuards(...guards)`
- Soporta clase (controlador) o método.
- Lee el target correcto (`descriptor.value` para método, `target` para clase).
- Combina guards nuevos + previos evitando duplicados (prioriza los nuevos).

#### `@SetMetadata(key, value)`
- Asigna metadata arbitraria en clase o método.

#### `@Catch(...exceptions)`
- Registra la clase como `@Injectable('singleton')`.
- Guarda las excepciones en metadata `FILTER`.

> Nota: `@Catch` solo define metadata. El registro efectivo lo hace `Application.useGlobalFilters()`.

### `src/container.ts`

Contenedor DI mínimo.

#### Responsabilidades

- Registrar providers (`addProvider`)
- Resolver instancias (`resolve`)
- Cachear singletons (`instances`)
- Detectar ciclos (`visited`)

#### Algoritmo de `resolve(token, visited = [])`

1. Si el token es una utilidad interna (`Reflector`), retorna una nueva instancia.
2. Si existe instancia singleton cacheada, la retorna.
3. Busca el provider registrado por token; si no existe => `ProviderNotFound`.
4. Si el token ya está en `visited` => `CircularDependency`.
5. Determina la clase concreta (`getProviderClass`).
6. Lee dependencias del constructor (`design:paramtypes`).
7. Lee metadata `INJECTABLE`.
8. Resuelve recursivamente dependencias (`visited + token`).
9. Si no hay metadata inyectable => `ProviderIsNotInjectable`.
10. Instancia la clase.
11. Si es singleton, cachea.
12. Retorna instancia.

#### Detalles importantes

- El contenedor **no** soporta tokens no-clase, `useValue`, `useFactory`, ni async providers.
- Las dependencias dependen de metadata de diseño emitida por TS.
- `Reflector` se trata como utilidad especial (no requiere registro como provider).

### `src/application.ts`

Es el núcleo de la librería. Orquesta bootstrap y ejecución.

#### Estado interno

- `container`: instancia de `Container`
- `filters`: `Map<ExceptionClass, FilterClass>` para filtros globales
- `bootstrapped`: evita doble registro de handlers

#### `create(configOptions, validationOptions)`
Factory estática simple.

#### `useGlobalFilters(...filters)`
- Verifica que cada clase tenga metadata `FILTER` (si no, `IsNotExceptionFilter`).
- Registra el filtro en el contenedor.
- Mapea cada excepción a la clase de filtro.

Comportamiento actual del mapeo:
- Se recorre en orden de registro.
- Si una misma excepción se registra más de una vez, la última gana (`Map#set`).
- En ejecución, se selecciona la primera coincidencia por orden de inserción que matchee `instanceof`.

#### `bootstrap()`
Responsable de registrar rutas IPC.

Pasos clave:

- Si ya se ejecutó, loguea y retorna (idempotente).
- Para cada controlador:
  - obtiene prefijo (`CONTROLLER`) o lanza `ControllerIsNotValid`
  - obtiene dependencias del constructor
  - resuelve guards del controlador
  - instancia el controlador resolviendo dependencias
  - itera métodos del prototipo (excepto `constructor`)
- Para cada método:
  - obtiene metadata `HANDLER`; si no existe, **continúa** (corrige el bug de métodos no decorados)
  - obtiene guards del método y compone con los del controlador
  - construye el path; si queda vacío, lanza `InvalidHandlerPathError`
  - crea `handlerCallback` común
  - registra en `ipcMain.handle` o `ipcMain.on`

Registro por tipo:

- `invoke`: `ipcMain.handle(path, handlerCallback)`
- `send`: `ipcMain.on(path, (event, data) => { void handlerCallback(event, data); })`

La variante `send` envuelve la promesa para evitar rechazos no manejados; los errores se procesan dentro de `handlerCallback` vía filtros.

#### `handlerCallback(event, data)`
Pipeline por request/evento:

1. Crea `ExecutionContext`.
2. Ejecuta guards en orden.
   - si uno retorna falso => `ForbiddenAccessError`
   - si lanza error => `useFilter`
3. Resuelve parámetros (`getParams`).
4. Ejecuta handler (`controllerExecute`).
5. Si algo falla en params/handler => `useFilter`.
6. Retorna el resultado (relevante para `invoke`).

#### `getParams(target, propertyKey, executionContext)`
- Lee metadata `PARAM`.
- Si no hay, retorna `[]`.
- Resuelve cada parámetro por índice:
  - `'ctx'` => `ExecutionContext`
  - `'event'` => evento IPC
  - `'payload'` => payload (con validación DTO si corresponde)
  - función => decorador custom (`fn(context)`)

Validación DTO (cuando `param === 'payload'`):

- Obtiene el tipo del parámetro desde `design:paramtypes`.
- Si es función, consulta metadata de `class-validator` (`getMetadataStorage().getTargetValidationMetadatas`).
- Si hay metadata de validación:
  - `plainToInstance` para convertir payload a instancia
  - `validate(instance, validationOptions)`
  - si hay errores => lanza `DataValidationError(errors)`
  - retorna instancia validada
- Si no hay metadata de validación, retorna payload original.

#### `guardExecute(guard, executionContext)`
- Llama `guard.canActivate(context)`.
- Normaliza el resultado con `resolveAsyncValue`.
- Devuelve booleano (`Boolean(result)`).

#### `controllerExecute(context, target, params)`
- Bindea el método al controlador.
- Ejecuta el handler.
- Desenvuelve Promises/Observables en bucle (soporta retornos anidados).

#### `resolveAsyncValue(value)`
Unifica manejo async:

- `Observable` => `firstValueFrom(value)` (toma un valor y completa la espera)
- `Promise` => `await value`
- otro valor => retorna tal cual

Este criterio se usa en guards, handler y filtros.

#### `useFilter(error, executionContext)`
- Loguea el error con `PROD_LOGGER`.
- Busca un filtro cuyo `exceptionClass` matchee por `instanceof`.
- Si hay match:
  - resuelve instancia del filtro desde el contenedor
  - ejecuta `catch(error, context)`
  - normaliza retorno async
- Si no hay match:
  - retorna `{ success: false, error: this.serializeError(error) }`

#### `serializeError(error)`
Serialización segura para respuesta IPC:

- Para `Error`: incluye `name`, `message` y propiedades enumerables.
- Para `DataValidationError`: agrega `errors` resumidos (`property`, `constraints`, `value`).
- Para valores no-Error: `{ message: String(error) }`.

### `src/utilities.ts`

#### `Reflector`
Helper para leer metadata con patrones comunes:

- `get`
- `getAll`
- `getAllAndOverride` (prioriza el último que define metadata, por el `reverse()`)
- `getAllAndMerge` (concatena arrays o mergea objetos)

`Application`/`Container` permiten inyectarlo como utilidad especial.

#### `ExecutionContext`
Objeto mutable (solo `payload` tiene setter) con:

- referencia a la clase controlador
- referencia al handler
- payload
- evento IPC

Se pasa a guards, filtros y custom param decorators.

#### `applyDecorators(...decorators)`
Compone decoradores aplicándolos al target correcto (clase o método).

#### `createParamDecorator(factory)`
Crea un parameter decorator que guarda la `factory` en metadata `PARAM` para el índice del parámetro.

En runtime, `Application.getParams()` detecta que el valor es una función y la ejecuta con el `ExecutionContext`.

### `src/errors.ts`

Errores base y específicos.

- `ElectronInjectorError`: base (setea `name`).
- Errores de DI/bootstrap: `ProviderNotFound`, `CircularDependency`, `ProviderIsNotInjectable`, `ControllerIsNotValid`, `IsNotExceptionFilter`, `InvalidHandlerPathError`.
- Errores runtime: `ForbiddenAccessError`, `DataValidationError`.

`DataValidationError` guarda:

- `messages` (constraints del primer error)
- `errors` (lista completa de `ValidationError`)

Esto permite a filtros responder con detalle sin perder una API simple (`Messages`).

### `src/debugger.ts`

Usa `debug` con namespaces propios:

- `electron-injector:prod`
- `electron-injector:dev`

Comportamiento:

- por defecto habilita `electron-injector:prod`
- `APP_LOGGER=true|*` habilita `electron-injector:*`
- `APP_LOGGER=<patrón>` delega el patrón a `debug`

Esto evita colisiones con apps que usan `app:*`.

## Contratos y convenciones internas

- La metadata se guarda en la función del método (`descriptor.value`) para handlers/guards de método.
- La metadata de parámetros se guarda por `(target, propertyKey)`.
- Los handlers se detectan únicamente por presencia de metadata `HANDLER`.
- Los métodos sin metadata de handler se ignoran.
- `bootstrap()` falla rápido ante configuración inválida (path vacío, controlador inválido, filtro inválido).
- El valor de retorno solo tiene sentido práctico para handlers `invoke` (`ipcMain.handle`).

## Decisiones de diseño actuales

- **Simplicidad sobre completitud**: contenedor DI pequeño, sin scopes avanzados.
- **Unificación async**: un solo helper para Promise/Observable.
- **IPC single-value**: Observables se resuelven con `firstValueFrom`.
- **Filtros globales**: simples de razonar y configurar.
- **Serialización de errores**: evita devolver objetos Error no serializables tal cual.

## Limitaciones conocidas / deuda técnica

Estas son áreas buenas para contribuir:

1. **DI limitado**
   - no hay `useValue`, `useFactory`, `useExisting`, tokens string/symbol
   - no hay scope por request/ventana
   - no hay lifecycle hooks

2. **Filtros**
   - solo globales (no por controlador/método)
   - el mapeo excepción->filtro es "último gana" al registrar

3. **Errores y respuestas**
   - el formato `{ success: false, error }` está fijo cuando no hay filtro
   - no hay interceptor/pipe formal (la validación está embebida en `@Payload`)

4. **Registro de rutas**
   - no hay API para desregistrar (`ipcMain.removeHandler/off`) ni re-bootstrap controlado
   - no detecta colisiones de canales explícitamente

5. **Tipado**
   - uso de `any` en varias rutas internas (normal por metadata/reflection), pero mejorable

6. **Pruebas**
   - cubren el flujo principal, pero faltan casos (dependencias circulares, provider faltante, orden de guards, observables, etc.)

## Cómo extender la librería

### Agregar un decorador

1. Define/usa una clave en `src/keys.ts` (si hace falta).
2. Implementa el decorador en `src/decorators.ts`.
3. Lee la metadata en `src/application.ts` (o donde aplique).
4. Exporta la API en `src/index.ts`.
5. Agrega pruebas y documentación.

### Agregar un nuevo tipo de parámetro

1. Extiende el valor almacenado en metadata `PARAM`.
2. Actualiza `getParams()` en `src/application.ts`.
3. Documenta el comportamiento (y el orden/precedencia si aplica).

### Agregar soporte de filtro por controlador/método

Sugerencia de enfoque:

- reutilizar metadata `FILTER` a nivel método/clase (o una nueva clave)
- en `useFilter()` buscar en orden: método -> controlador -> global
- mantener compatibilidad con `useGlobalFilters()`

### Agregar proveedores tipo factory/value

Impacta principalmente `src/container.ts` y `src/types.ts`:

- ampliar `Provider`
- ajustar `addProvider/getProviderClass/resolve`
- definir semántica de singleton/transient para factories/values

## Testing y CI

### Ejecutar localmente

```bash
pnpm install
pnpm run typecheck
pnpm run test
```

### Cómo funcionan los tests

Los tests se ejecutan sobre `dist/` (el script de test hace build antes). Para evitar dependencia de Electron real:

- `tests/electron-mock.mjs` implementa un mock mínimo de `ipcMain`
- `tests/loader.mjs` intercepta imports de `electron` via loader de Node
- `tests/register.mjs` registra el loader (`module.register`)

Esto permite probar la lógica de registro y ejecución de handlers sin levantar Electron.

### CI

Workflow: `.github/workflows/ci.yml`

- Node 20/22/24
- instala deps con pnpm
- corre `typecheck` y `test`

## Build y publicación

### Build

```bash
pnpm run build
```

`tsup` genera:

- ESM: `dist/index.js`
- CJS: `dist/index.cjs`
- tipos: `dist/index.d.ts` y `dist/index.d.cts`

### Packaging

`package.json` define:

- `exports` para `import`/`require`
- `types` y `module`/`main`
- `files` incluye `dist/`, `README.md`, `LICENSE`
- `prepublishOnly` ejecuta build

## Guía para contribuir

1. Crea una rama desde `master`.
2. Instala dependencias con `pnpm install`.
3. Si cambias comportamiento público, actualiza:
   - `README.md`
   - `docs/guia-de-uso.md`
   - `docs/arquitectura-interna.md` (si aplica)
4. Agrega/ajusta tests en `tests/`.
5. Ejecuta:
   - `pnpm run typecheck`
   - `pnpm run test`
6. Abre PR con una descripción clara del problema y la solución.

### Convenciones recomendadas para PRs

- Cambios pequeños y enfocados.
- Tests que reproduzcan el bug antes del fix (cuando aplique).
- Mantener compatibilidad de API salvo motivo explícito.
- Evitar romper el contrato de serialización de errores sin documentarlo.
