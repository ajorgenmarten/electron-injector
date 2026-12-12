import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';

import { ipcMain } from 'electron';
import { IsString } from 'class-validator';
import {
  Application,
  Controller,
  Injectable,
  OnInvoke,
  OnSend,
  Payload,
  UseGuards,
  Catch,
  createParamDecorator,
  InvalidHandlerPathError,
  DataValidationError,
  ForbiddenAccessError,
} from '../dist/index.js';

function resetIpc() {
  ipcMain._reset();
}

function decorateClass(klass, ...decorators) {
  for (const decorator of decorators) decorator(klass);
  return klass;
}

function decorateMethod(klass, methodName, ...decorators) {
  let descriptor = Object.getOwnPropertyDescriptor(klass.prototype, methodName);
  for (const decorator of decorators) {
    const result = decorator(klass.prototype, methodName, descriptor);
    if (result) descriptor = result;
  }
  if (descriptor)
    Object.defineProperty(klass.prototype, methodName, descriptor);
}

function decorateParam(klass, methodName, index, ...decorators) {
  for (const decorator of decorators) {
    decorator(klass.prototype, methodName, index);
  }
}

class CreateUserDto {
  name;
}
IsString()(CreateUserDto.prototype, 'name');

test('bootstrap registers invoke/send handlers and skips undecorated methods', async () => {
  resetIpc();

  class UserService {
    getName() {
      return 'alice';
    }
  }
  decorateClass(UserService, Injectable());

  class UserController {
    constructor(service) {
      this.service = service;
      this.last = null;
    }

    get(_payload) {
      return { name: this.service.getName() };
    }

    ping(payload) {
      this.last = payload;
    }

    helper() {
      return 'not a route';
    }
  }
  decorateClass(UserController, Controller('user'));
  decorateMethod(UserController, 'get', OnInvoke('get'));
  decorateMethod(UserController, 'ping', OnSend('ping'));
  decorateParam(UserController, 'ping', 0, Payload());
  Reflect.defineMetadata('design:paramtypes', [UserService], UserController);

  const app = Application.create({
    providers: [UserService],
    controllers: [UserController],
  });
  app.bootstrap();

  assert.deepEqual([...ipcMain._handlers.keys()].sort(), ['user:get']);
  assert.deepEqual([...ipcMain._listeners.keys()].sort(), ['user:ping']);

  const result = await ipcMain._invoke('user:get', { any: true });
  assert.deepEqual(result, { name: 'alice' });

  await ipcMain._emit('user:ping', { hello: 'world' });
});

test('bootstrap is idempotent', () => {
  resetIpc();

  class AppController {
    ping() {
      return 'pong';
    }
  }
  decorateClass(AppController, Controller('app'));
  decorateMethod(AppController, 'ping', OnInvoke('ping'));

  const app = Application.create({ controllers: [AppController] });
  app.bootstrap();
  app.bootstrap();

  assert.equal(ipcMain._handlers.size, 1);
  assert.equal(ipcMain._listeners.size, 0);
});

test('empty resolved path throws InvalidHandlerPathError', () => {
  resetIpc();

  class EmptyController {
    empty() {
      return true;
    }
  }
  decorateClass(EmptyController, Controller(''));
  decorateMethod(EmptyController, 'empty', OnInvoke(''));

  const app = Application.create({ controllers: [EmptyController] });
  assert.throws(
    () => app.bootstrap(),
    (err) => {
      assert(err instanceof InvalidHandlerPathError);
      assert.match(err.message, /empty IPC channel/);
      return true;
    },
  );
});

test('DTO validation rejects invalid payload and filter can handle it', async () => {
  resetIpc();

  class ValidationFilter {
    catch(error) {
      return { ok: false, kind: 'validation', message: error.message };
    }
  }
  decorateClass(ValidationFilter, Catch(DataValidationError));

  class UserController {
    create(dto) {
      return { ok: true, name: dto.name };
    }
  }
  decorateClass(UserController, Controller('user'));
  decorateMethod(UserController, 'create', OnInvoke('create'));
  decorateParam(UserController, 'create', 0, Payload());
  Reflect.defineMetadata(
    'design:paramtypes',
    [CreateUserDto],
    UserController.prototype,
    'create',
  );

  const app = Application.create({ controllers: [UserController] });
  app.useGlobalFilters(ValidationFilter);
  app.bootstrap();

  const bad = await ipcMain._invoke('user:create', { name: 123 });
  assert.equal(bad.ok, false);
  assert.equal(bad.kind, 'validation');
  assert.match(bad.message, /Validation failed/);

  const good = await ipcMain._invoke('user:create', { name: 'bob' });
  assert.deepEqual(good, { ok: true, name: 'bob' });
});

test('guard blocks access and custom param decorator works', async () => {
  resetIpc();

  const CurrentUser = createParamDecorator((ctx) => ({
    id: 7,
    token: ctx.payload?.token,
  }));

  class AllowGuard {
    canActivate() {
      return true;
    }
  }
  decorateClass(AllowGuard, Injectable());

  class DenyGuard {
    canActivate() {
      return false;
    }
  }
  decorateClass(DenyGuard, Injectable());

  class ForbiddenFilter {
    catch(error) {
      return { ok: false, reason: 'forbidden', message: error.message };
    }
  }
  decorateClass(ForbiddenFilter, Catch(ForbiddenAccessError));

  class SecureController {
    blocked() {
      return 'never';
    }
    me(user) {
      return user;
    }
  }
  decorateClass(SecureController, Controller('secure'), UseGuards(AllowGuard));
  decorateMethod(
    SecureController,
    'blocked',
    OnInvoke('blocked'),
    UseGuards(DenyGuard),
  );
  decorateMethod(SecureController, 'me', OnInvoke('me'));
  decorateParam(SecureController, 'me', 0, CurrentUser());

  const app = Application.create({
    providers: [AllowGuard, DenyGuard],
    controllers: [SecureController],
  });
  app.useGlobalFilters(ForbiddenFilter);
  app.bootstrap();

  const blocked = await ipcMain._invoke('secure:blocked', { path: 'x' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'forbidden');
  assert.match(blocked.message, /blocked by the guard/);

  const me = await ipcMain._invoke('secure:me', { token: 't' });
  assert.deepEqual(me, { id: 7, token: 't' });
});

test('send handler errors are routed to filters and do not throw', async () => {
  resetIpc();

  class Boom extends Error {}

  class BoomFilter {
    catch() {
      return { handled: true };
    }
  }
  decorateClass(BoomFilter, Catch(Boom));

  class EvtController {
    go() {
      throw new Boom('boom');
    }
  }
  decorateClass(EvtController, Controller('evt'));
  decorateMethod(EvtController, 'go', OnSend('go'));

  const app = Application.create({ controllers: [EvtController] });
  app.useGlobalFilters(BoomFilter);
  app.bootstrap();

  await ipcMain._emit('evt:go', {});
});
