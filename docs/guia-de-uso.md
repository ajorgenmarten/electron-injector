# Guía de uso (electron-injector)

Esta guía explica cómo usar `electron-injector` para estructurar la IPC del **proceso main** de Electron con inyección de dependencias, decoradores, guards, validación y filtros de errores.

> La librería está pensada para el **main process** (usa `ipcMain`). No está diseñada para ejecutarse en el renderer.

## Índice

- [Requisitos](#requisitos)
- [Instalación](#instalación)
- [Configuración de TypeScript](#configuración-de-typescript)
- [Uso con electron-vite / @quick-start/electron (React + TypeScript)](#uso-con-electron-vite--quick-startelectron-react--typescript)
- [Inicio rápido](#inicio-rápido)
- [Conectar con preload y renderer](#conectar-con-preload-y-renderer)
- [Conceptos principales](#conceptos-principales)
- [Controladores e IPC](#controladores-e-ipc)
- [Parámetros de handlers](#parámetros-de-handlers)
- [Inyección de dependencias](#inyección-de-dependencias)
- [Guards (autorización/control de acceso)](#guards-autorizacióncontrol-de-acceso)
- [Validación de payload con DTOs](#validación-de-payload-con-dtos)
- [Manejo de errores con filtros](#manejo-de-errores-con-filtros)
- [ExecutionContext](#executioncontext)
- [Utilidades](#utilidades)
- [Logging](#logging)
- [Comportamiento y limitaciones actuales](#comportamiento-y-limitaciones-actuales)
- [Solución de problemas](#solución-de-problemas)
- [Referencia rápida de API](#referencia-rápida-de-api)

## Requisitos

- Electron (peer dependency)
- Node.js compatible con tu versión de Electron
- TypeScript con decoradores y metadata de reflexión
- `reflect-metadata` (la trae `electron-injector` como dependencia y se importa automáticamente)

Dependencias peer usadas por features específicas:

- `class-validator` + `class-transformer`: validación automática de DTOs en `@Payload()`
- `rxjs`: soporte para `Observable` en guards/handlers/filtros

> `electron-injector` se ejecuta en el **proceso main**. Los decoradores/controladores no se usan en el renderer.

## Instalación

Con pnpm (recomendado si tu proyecto fue creado con `pnpm create @quick-start/electron`):

```bash
pnpm add electron-injector rxjs class-validator class-transformer
```

Con npm:

```bash
npm install electron-injector rxjs class-validator class-transformer
```

Con yarn:

```bash
yarn add electron-injector rxjs class-validator class-transformer
```

> `reflect-metadata` es dependencia de `electron-injector` y la librería ya la importa; no necesitas instalarla por separado en tu proyecto.

### Dependencia de build importante (Vite/SWC)

Si tu main process se compila con un pipeline basado en SWC (muy común en plantillas con Vite/electron-vite), instala `@swc/core` **en tu proyecto** (no viene instalado por usar esta librería):

```bash
pnpm add -D @swc/core
# o: npm install -D @swc/core
```

Sin `@swc/core` puedes ver errores de compilación al procesar decoradores/metadata en el main process.

## Configuración de TypeScript

Habilita decoradores y metadata en la config TS que use el **main process**:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "node",
    "types": ["node", "electron"]
  }
}
```

Notas:

- `emitDecoratorMetadata` es clave para que la inyección por constructor funcione (metadata `design:paramtypes`).
- `experimentalDecorators` debe estar habilitado (la librería usa decoradores legacy).
- Si tu proyecto tiene varios tsconfig (por ejemplo `tsconfig.node.json`, `tsconfig.web.json`), aplica esto en el tsconfig del **main** (y del preload si ahí también usas TS con decoradores/clases que lo requieran).

## Uso con electron-vite / @quick-start/electron (React + TypeScript)

Este caso es muy común: proyecto creado con `pnpm create @quick-start/electron` (plantilla React + TypeScript, basada en electron-vite).

### 1) Instala dependencias

```bash
pnpm add electron-injector rxjs class-validator class-transformer
pnpm add -D @swc/core
```

Por qué `@swc/core`:

- La DI y la validación dependen de metadata de decoradores (`emitDecoratorMetadata`).
- En plantillas con Vite/electron-vite, el main process se transpila con un pipeline que normalmente no emite esa metadata por defecto.
- `@swc/core` permite compilar el main con soporte de decoradores + metadata.
- Es una dependencia de **build de tu proyecto** (tu bundler la usa). No se instala automáticamente por tener `electron-injector`.

### 2) Habilita decoradores/metadata en el TS del main

En muchos proyectos de este template existe `tsconfig.node.json` (o similar) para `src/main` y `src/preload`. Asegura al menos esto:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

Recomendaciones:

- Aplica esto en el tsconfig que realmente compila el **main** (`tsconfig.node.json` en plantillas electron-vite).
- Si solo editas `tsconfig.json` raíz pero el main usa otro tsconfig, la DI puede fallar en runtime/build.
- No es necesario configurar esto para el renderer salvo que tú mismo uses decoradores allí.

### 3) Configura electron-vite para emitir metadata de decoradores en main

En `electron.vite.config.ts`, usa `swcPlugin()` de `electron-vite` en la sección `main` (requiere `@swc/core`).

Ejemplo recomendado (plantilla React):

```ts
import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin, swcPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), swcPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()]
  }
})
```

Notas:

- Lo crítico para `electron-injector` es la sección `main`.
- `swcPlugin()` hace que el código del main se compile con SWC y respete `emitDecoratorMetadata` (si `@swc/core` está instalado).
- Si tu preload también usa clases/decoradores que requieren metadata, puedes agregar `swcPlugin()` también en `preload`.
- El renderer (React) no necesita la configuración de decoradores de esta librería.

### 4) Importa `reflect-metadata` al inicio del main

En `src/main/index.ts` (o tu entrypoint del main), como primera línea:

```ts
import 'reflect-metadata'
```

Hazlo antes de importar/controladores que usen decoradores o de llamar `Application.create(...)`.

### 5) Arranque en `src/main/index.ts` (ejemplo)

```ts
import 'reflect-metadata'
import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { Application } from 'electron-injector'
import { AppController } from './app/controllers/app.controller'
import { AppService } from './app/services/app.service'

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.electron')

  const application = Application.create({
    providers: [AppService],
    controllers: [AppController]
  })

  application.bootstrap()
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})
```

Adapta rutas/imports a tu estructura real.

### 6) Ubicación recomendada del código

Una estructura típica:

```text
src/
  main/
    index.ts
    app/
      controllers/
      services/
      guards/
      filters/
      dto/
  preload/
    index.ts
    index.d.ts
  renderer/
    src/...
```

La lógica con decoradores de `electron-injector` vive en `src/main`.

### 7) Nota sobre hot reload / reinicio del main

- `Application.bootstrap()` registra handlers en `ipcMain` y es idempotente dentro de la misma instancia.
- Si el proceso main se reinicia por completo en cada cambio (caso normal), no hay problema.
- Evita registrar manualmente los mismos canales en `ipcMain` fuera de la librería.

## Inicio rápido

```ts
// main.ts
import 'reflect-metadata';
import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { Application } from 'electron-injector';
import { UserController } from './controllers/user.controller';
import { UserService } from './services/user.service';

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
  const application = Application.create({
    providers: [UserService],
    controllers: [UserController],
  });

  application.bootstrap();
  createWindow();
});
```

```ts
// services/user.service.ts
import { Injectable } from 'electron-injector';

@Injectable()
export class UserService {
  findAll() {
    return [{ id: '1', name: 'Ada' }];
  }
}
```

```ts
// controllers/user.controller.ts
import { Controller, OnInvoke } from 'electron-injector';
import { UserService } from '../services/user.service';

@Controller('user')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @OnInvoke('findAll')
  findAll() {
    return this.userService.findAll();
  }
}
```

Desde el preload/renderer (ejemplo con `invoke`):

```ts
const users = await ipcRenderer.invoke('user:findAll');
```

## Conectar con preload y renderer

En proyectos con `contextIsolation: true` (recomendado), no llames `ipcRenderer` directamente desde React. Expón una API controlada en el preload.

### Preload (`src/preload/index.ts`)

```ts
import { contextBridge, ipcRenderer } from 'electron'

const api = {
  user: {
    findAll: () => ipcRenderer.invoke('user:findAll'),
    refresh: (payload: { source: string }) => ipcRenderer.send('user:refresh-requested', payload)
  }
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  // @ts-ignore
  window.api = api
}
```

### Tipos del preload (`src/preload/index.d.ts`)

```ts
declare global {
  interface Window {
    api: {
      user: {
        findAll: () => Promise<Array<{ id: string; name: string }>>
        refresh: (payload: { source: string }) => void
      }
    }
  }
}
```

### Uso en React (`src/renderer/src/...`)

```tsx
export function UsersPage() {
  const load = async () => {
    const users = await window.api.user.findAll()
    console.log(users)
  }

  return <button onClick={load}>Cargar</button>
}
```

Notas:

- `@OnInvoke(...)` se consume con `ipcRenderer.invoke(...)` (request/response).
- `@OnSend(...)` se consume con `ipcRenderer.send(...)` (one-way).
- El nombre del canal debe coincidir exactamente con el que construye la librería (`prefijo:path`).

## Conceptos principales

- **Application**: contenedor principal. Registra providers, resuelve controladores y registra handlers IPC.
- **Controller**: clase que agrupa handlers IPC bajo un prefijo.
- **Provider/Injectable**: clase administrada por el contenedor DI.
- **Handler**: método decorado con `@OnInvoke` o `@OnSend`.
- **Guard**: decide si un handler puede ejecutarse.
- **Filter**: maneja excepciones lanzadas durante guards/validación/ejecución.
- **ExecutionContext**: contexto de ejecución disponible en guards, filtros y decoradores de parámetros personalizados.

## Controladores e IPC

### `@Controller(prefix?)`

Marca una clase como controlador. El `prefix` se usa para construir el canal IPC.

```ts
import { Controller } from 'electron-injector';

@Controller('users')
export class UsersController {}
```

### `@OnInvoke(path?)`

Registra un handler para `ipcMain.handle(channel, ...)`. Es el equivalente a una llamada request/response (el renderer espera una respuesta).

```ts
import { Controller, OnInvoke } from 'electron-injector';

@Controller('users')
export class UsersController {
  @OnInvoke('list')
  list() {
    return [];
  }
}
```

Canal resultante: `users:list`.

### `@OnSend(path?)`

Registra un handler para `ipcMain.on(channel, ...)`. Es un flujo unidireccional (no responde al renderer).

```ts
import { Controller, OnSend, Payload } from 'electron-injector';

@Controller('users')
export class UsersController {
  @OnSend('refresh-requested')
  onRefreshRequested(@Payload() payload: { source: string }) {
    console.log('refresh from', payload.source);
    // No hay valor de retorno hacia el renderer en este flujo.
  }
}
```

### Cómo se construye el nombre del canal

El canal se construye como:

- `"<prefix>:<path>"` si ambos existen
- `"<prefix>"` si solo hay prefijo
- `"<path>"` si solo hay path

Si el resultado queda vacío (`''`), `bootstrap()` lanza `InvalidHandlerPathError`.

Ejemplos:

- `@Controller('user')` + `@OnInvoke('get')` => `user:get`
- `@Controller('user')` + `@OnInvoke('')` => `user`
- `@Controller('')` + `@OnInvoke('ping')` => `ping`
- `@Controller('')` + `@OnInvoke('')` => error

## Parámetros de handlers

Los decoradores de parámetros indican qué valor inyectar en cada argumento del método.

### `@Payload()`

Inyecta el payload enviado por el renderer.

```ts
@OnInvoke('create')
create(@Payload() data: { name: string }) {
  return data;
}
```

Si el tipo del parámetro es una clase con metadata de validación de `class-validator`, el payload se transforma y valida automáticamente (ver sección de validación).

### `@Event()`

Inyecta el evento IPC (`IpcMainInvokeEvent` o `IpcMainEvent`).

```ts
import { Event, OnInvoke } from 'electron-injector';
import type { IpcMainInvokeEvent } from 'electron';

@OnInvoke('who-called')
whoCalled(@Event() event: IpcMainInvokeEvent) {
  return { senderId: event.sender.id };
}
```

### `@Ctx()`

Inyecta el `ExecutionContext` completo.

```ts
import { Ctx, ExecutionContext, OnInvoke } from 'electron-injector';

@OnInvoke('inspect')
inspect(@Ctx() ctx: ExecutionContext) {
  return {
    payload: ctx.payload,
    hasEvent: Boolean(ctx.event),
  };
}
```

### `createParamDecorator(factory)`

Crea decoradores de parámetros personalizados.

```ts
import { createParamDecorator, ExecutionContext } from 'electron-injector';

export const CurrentUser = createParamDecorator((ctx: ExecutionContext) => {
  return ctx.payload?.user;
});
```

Uso:

```ts
@OnInvoke('profile')
profile(@CurrentUser() user: { id: string }) {
  return user;
}
```

La `factory` recibe el `ExecutionContext` y su valor de retorno se inyecta en el parámetro.

## Inyección de dependencias

### Registrar providers

Los providers se registran al crear la aplicación:

```ts
const app = Application.create({
  providers: [UserService, AuthGuard, UsersControllerDependency],
  controllers: [UsersController],
});
```

También puedes registrar una clase con token explícito:

```ts
const app = Application.create({
  providers: [
    { provided: UserService, useClass: UserService },
  ],
  controllers: [UsersController],
});
```

> Forma soportada actualmente: clase directa o `{ provided, useClass }`.

### `@Injectable(type?)`

Marca una clase como inyectable.

```ts
import { Injectable } from 'electron-injector';

@Injectable() // singleton por defecto
export class UserService {}

@Injectable('transient') // nueva instancia en cada resolución
export class RequestScopedHelper {}
```

Tipos:

- `singleton` (default): una sola instancia por contenedor.
- `transient`: se crea una instancia nueva cada vez que se resuelve.

### Inyección por constructor

Las dependencias se resuelven por el tipo del parámetro del constructor (metadata `design:paramtypes`).

```ts
@Controller('users')
export class UsersController {
  constructor(
    private readonly userService: UserService,
    private readonly reflector: Reflector,
  ) {}
}
```

### Reglas importantes del contenedor

- Un provider debe estar decorado con `@Injectable()` para poder instanciarse (salvo utilidades internas como `Reflector`).
- Si falta un provider registrado, se lanza `ProviderNotFound`.
- Si hay una dependencia circular, se lanza `CircularDependency`.
- Si una clase no es inyectable, se lanza `ProviderIsNotInjectable`.

## Guards (autorización/control de acceso)

Un guard implementa `CanActivate` y retorna `boolean` o `Promise<boolean>` o `Observable<boolean>`.

```ts
import { CanActivate, ExecutionContext, Injectable } from 'electron-injector';

@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const token = context.payload?.token;
    return token === 'secret';
  }
}
```

### Aplicar guards

A nivel controlador:

```ts
import { Controller, UseGuards } from 'electron-injector';

@Controller('admin')
@UseGuards(AuthGuard)
export class AdminController {}
```

A nivel método:

```ts
@Controller('admin')
export class AdminController {
  @OnInvoke('delete-user')
  @UseGuards(AuthGuard)
  deleteUser() {
    return { ok: true };
  }
}
```

Puedes combinar ambos. Los guards del controlador se ejecutan antes que los del método (manteniendo el orden y evitando duplicados).

### Qué pasa cuando un guard rechaza

- Si `canActivate` retorna `false` (o un Promise/Observable que resuelve a `false`), se lanza `ForbiddenAccessError`.
- Ese error puede ser capturado por un filtro (`@Catch(ForbiddenAccessError)`).

## Validación de payload con DTOs

Cuando un parámetro decorado con `@Payload()` tiene un tipo de clase con decoradores de `class-validator`, `electron-injector`:

1. Convierte el payload plano a instancia de la clase (`class-transformer` `plainToInstance`).
2. Valida la instancia (`class-validator` `validate`).
3. Si hay errores, lanza `DataValidationError`.
4. Si no hay errores, inyecta la instancia validada.

```ts
import { IsEmail, IsString } from 'class-validator';
import { Controller, OnInvoke, Payload } from 'electron-injector';

class CreateUserDto {
  @IsString()
  name!: string;

  @IsEmail()
  email!: string;
}

@Controller('users')
export class UsersController {
  @OnInvoke('create')
  create(@Payload() dto: CreateUserDto) {
    // dto es una instancia validada de CreateUserDto
    return { ok: true, name: dto.name };
  }
}
```

### Opciones de validación

Puedes pasar opciones de `class-validator` como segundo argumento de `Application.create(...)`:

```ts
const app = Application.create(
  { controllers: [UsersController], providers: [] },
  { whitelist: true, forbidNonWhitelisted: true },
);
```

Esas opciones se pasan a `validate()`.

### `DataValidationError`

`DataValidationError` extiende `ElectronInjectorError` e incluye:

- `message`: resumen del primer error de validación
- `Messages`: `constraints` del primer error (getter)
- `Errors`: arreglo completo de `ValidationError[]` (getter)

## Manejo de errores con filtros

Los filtros permiten capturar excepciones y devolver una respuesta controlada.

### Definir un filtro

Usa `@Catch(...ExceptionClasses)` e implementa `catch(error, context)`.

```ts
import { Catch, ExceptionFilter, ExecutionContext } from 'electron-injector';
import { DataValidationError } from 'electron-injector';

@Catch(DataValidationError)
export class ValidationFilter implements ExceptionFilter {
  catch(error: DataValidationError, context: ExecutionContext) {
    return {
      ok: false,
      type: 'validation',
      message: error.message,
      details: error.Errors.map((e) => ({
        property: e.property,
        constraints: e.constraints,
      })),
      handler: context.getHandler().name,
    };
  }
}
```

### Registrar filtros globales

```ts
const app = Application.create({ controllers: [UsersController], providers: [] });
app.useGlobalFilters(ValidationFilter);
app.bootstrap();
```

Notas:

- `useGlobalFilters(...)` espera clases decoradas con `@Catch(...)`.
- El decorador `@Catch(...)` marca el filtro como `@Injectable()` (singleton), por lo que el contenedor puede resolverlo.
- Los filtros registrados aquí son **globales** (aplican a handlers registrados por la app).

### Qué captura un filtro

Durante la ejecución de un handler, se pasan por `useFilter(...)` los errores lanzados en:

- guards
- resolución/validación de parámetros
- ejecución del handler

### Respuesta por defecto (sin filtro)

Si no hay un filtro que coincida con el error, la librería devuelve:

```ts
{
  success: false,
  error: {
    name: 'ErrorName',
    message: '...',
    // ...propiedades enumerables del error
  }
}
```

Para `DataValidationError`, además se serializa una versión resumida de `errors` (property/constraints/value).

## ExecutionContext

`ExecutionContext` expone información del handler actual:

```ts
class ExecutionContext {
  getHandler(); // función/método handler
  getClass<T>(); // clase controlador
  get payload(); // payload recibido
  set payload(value); // permite reemplazar payload
  get event();  // IpcMainEvent | IpcMainInvokeEvent
}
```

Se usa en:

- guards (`canActivate(context)`)
- filtros (`catch(error, context)`)
- decoradores de parámetros personalizados (`createParamDecorator((context) => ...)`)

## Utilidades

### `Reflector`

`Reflector` es una utilidad para leer metadata (útil en guards/filtros). Puede inyectarse por constructor.

```ts
import { Injectable, CanActivate, ExecutionContext, Reflector } from 'electron-injector';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<string[]>('roles', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles?.length) return true;
    const userRole = context.payload?.role;
    return roles.includes(userRole);
  }
}
```

Métodos:

- `get(key, target)`
- `getAll(key, ...targets)`
- `getAllAndOverride(key, ...targets)`
- `getAllAndMerge(key, ...targets)`

### `SetMetadata(key, value)`

Asigna metadata a una clase o método.

```ts
import { SetMetadata, OnInvoke } from 'electron-injector';

@OnInvoke('admin-action')
@SetMetadata('roles', ['admin'])
adminAction() {}
```

### `applyDecorators(...decorators)`

Compone varios decoradores en uno solo.

```ts
import { applyDecorators, SetMetadata, UseGuards } from 'electron-injector';

export const AdminOnly = () =>
  applyDecorators(
    SetMetadata('roles', ['admin']),
    UseGuards(AuthGuard),
  );
```

## Logging

La librería usa `debug` con namespaces propios:

- `electron-injector:prod` (habilitado por defecto)
- `electron-injector:dev`

Control por variable de entorno `APP_LOGGER`:

- `APP_LOGGER=true` o `APP_LOGGER=*` => habilita `electron-injector:*`
- `APP_LOGGER=<patrón debug>` => usa ese patrón tal cual
- no definida/vacía => habilita `electron-injector:prod`

Ejemplos:

```bash
APP_LOGGER=true electron .
APP_LOGGER=electron-injector:* electron .
```

## Comportamiento y limitaciones actuales

- Solo proceso main (Electron `ipcMain`).
- `bootstrap()` registra handlers una sola vez (idempotente). Llamadas posteriores no vuelven a registrar rutas.
- Los métodos del controlador sin `@OnInvoke/@OnSend` se ignoran.
- Un canal IPC vacío provoca `InvalidHandlerPathError`.
- Los providers soportados son: clase directa o `{ provided, useClass }` (no hay `useValue`/`useFactory`/`useExisting`).
- La DI resuelve dependencias por metadata de tipo de constructor (`design:paramtypes`); requiere decoradores/metadata emitida correctamente.
- Filtros de excepción: registro global vía `useGlobalFilters(...)` (no hay binding por controlador/método en esta versión).
- Respuestas async: Promises y Observables son soportados; para Observables se toma el primer valor (`firstValueFrom`).

## Solución de problemas

### "Provider 'X' is not injectable" / "Provider 'undefined' not found"

Causas comunes:

- Falta `@Injectable()` en la clase que quieres inyectar.
- Falta registrar el provider en `Application.create({ providers: [...] })`.
- Falta `emitDecoratorMetadata: true` en el tsconfig del main.
- El main se está compilando sin emitir metadata de decoradores (en plantillas electron-vite, falta `swcPlugin()` en `main` o falta `@swc/core`).

### No se ejecutan los decoradores / errores raros al arrancar el main

Revisa:

- `import 'reflect-metadata'` está al inicio del entrypoint del main.
- `experimentalDecorators: true` y `emitDecoratorMetadata: true` están en el tsconfig correcto.
- Instalaste `@swc/core` si usas `swcPlugin()`.

### `InvalidHandlerPathError: ... resolved to an empty IPC channel`

Ocurre cuando el prefijo del controlador y el path del handler quedan vacíos. Define al menos uno:

```ts
@Controller('app')
export class AppController {
  @OnInvoke('ping')
  ping() { return 'pong' }
}
```

### La validación DTO no se ejecuta

La validación automática solo ocurre si:

- el parámetro usa `@Payload()`
- el tipo del parámetro es una clase
- esa clase tiene decoradores de `class-validator`
- `emitDecoratorMetadata` está activo (para que el tipo se pueda leer en runtime)

También recuerda instalar `class-validator` y `class-transformer`.

### No recibo respuesta desde un handler `@OnSend`

`@OnSend` usa `ipcMain.on` (flujo unidireccional). No devuelve respuesta al renderer. Si necesitas request/response usa `@OnInvoke` + `ipcRenderer.invoke`.

### `DataValidationError` / errores no llegan como esperaba al renderer

- Si registras un filtro con `@Catch(DataValidationError)` puedes dar forma a la respuesta.
- Si no hay filtro, la librería devuelve `{ success: false, error: { name, message, ... } }` serializado.

## Referencia rápida de API

### Clases

- `Application.create(configOptions, validationOptions?)`
- `application.useGlobalFilters(...filters)`
- `application.bootstrap()`
- `ExecutionContext`
- `Reflector`

### Decoradores

- `@Controller(path?)`
- `@Injectable(type?)` (`'singleton' | 'transient'`)
- `@OnInvoke(path?)`
- `@OnSend(path?)`
- `@Payload()`
- `@Event()`
- `@Ctx()`
- `@UseGuards(...guards)`
- `@SetMetadata(key, value)`
- `@Catch(...exceptions)`
- `applyDecorators(...decorators)`
- `createParamDecorator(factory)`

### Errores exportados

- `ElectronInjectorError`
- `ProviderNotFound`
- `CircularDependency`
- `ProviderIsNotInjectable`
- `ControllerIsNotValid`
- `IsNotExceptionFilter`
- `ForbiddenAccessError`
- `DataValidationError`
- `InvalidHandlerPathError`

### Interfaces / tipos

- `CanActivate`
- `ExceptionFilter`
- `ConfigOptions`
- `InjectableType`
