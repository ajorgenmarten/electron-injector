import { firstValueFrom, isObservable } from 'rxjs';
import { Container } from './container';
import { DEV_LOGGER, PROD_LOGGER } from './debugger';
import {
  ControllerIsNotValid,
  DataValidationError,
  ForbiddenAccessError,
  InvalidHandlerPathError,
  IsNotExceptionFilter,
} from './errors';
import { CONTROLLER, FILTER, GUARD, HANDLER, PARAM } from './keys';
import type {
  CanActivate,
  Class,
  ConfigOptions,
  ExceptionFilter,
  HandlerMetadata,
} from './types';
import { ExecutionContext } from './utilities';
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import {
  getMetadataStorage,
  validate,
  ValidatorOptions,
} from 'class-validator';
import { plainToInstance } from 'class-transformer';

export class Application {
  private container = new Container();
  private filters: Map<Class, Class<ExceptionFilter>> = new Map();
  private bootstrapped = false;

  static create(
    configOptions: ConfigOptions,
    validationOptions: ValidatorOptions = {},
  ) {
    return new Application(configOptions, validationOptions);
  }

  useGlobalFilters(...filters: Class<ExceptionFilter>[]) {
    for (const filter of filters) {
      const exceptionsClasses = Reflect.getMetadata(FILTER, filter) as
        | Class[]
        | undefined;
      if (!exceptionsClasses) throw new IsNotExceptionFilter(filter.name);
      exceptionsClasses.forEach((excls: Class) => {
        this.filters.set(excls, filter);
        this.container.addProvider(filter);
      });
    }
  }

  constructor(
    private configOptions: ConfigOptions,
    private validationOptions: ValidatorOptions,
  ) {
    this.loadProviders();
  }

  private loadProviders() {
    for (const provider of this.configOptions.providers || []) {
      this.container.addProvider(provider);
      const providerName =
        typeof provider === 'object' ? provider.provided.name : provider.name;
      DEV_LOGGER(`[Electron Injector] Provider ${providerName} loaded`);
    }
  }

  bootstrap() {
    if (this.bootstrapped) {
      DEV_LOGGER(
        '[Electron Injector] Application already bootstrapped, skipping',
      );
      return;
    }
    this.bootstrapped = true;

    for (const controller of this.configOptions.controllers || []) {
      const controllerPrefix = this.getControllerPrefix(controller);
      const controllerDependencies = this.getControllerDependencies(
        controller,
      ) as any[];
      const controllerGuards = this.getGuards(controller);

      const controllerInstance = new controller(
        ...controllerDependencies.map((dep) => this.container.resolve(dep)),
      );
      const controllerMethods = Object.getOwnPropertyNames(
        controllerInstance.constructor.prototype,
      ).filter((method) => method !== 'constructor');

      for (const controllerMethod of controllerMethods) {
        // 1. Obtener la metadata del handler
        const handlerMetadata = this.getHandlerMetadata(
          controllerInstance[controllerMethod],
        );
        if (!handlerMetadata) continue;

        // 2. Obtener los guards del handler
        const handlerGuards = this.getGuards(
          controllerInstance[controllerMethod],
        );

        const guards = controllerGuards
          .filter((guard) => !handlerGuards.includes(guard))
          .concat(handlerGuards)
          .map((guard) => this.container.resolve(guard));

        const path = this.buildPath(controllerPrefix, handlerMetadata.path);
        if (!path) {
          throw new InvalidHandlerPathError(controller.name, controllerMethod);
        }

        const handlerCallback = async (
          event: IpcMainEvent | IpcMainInvokeEvent,
          data: any,
        ) => {
          const executionContext = new ExecutionContext(
            controller,
            controllerInstance[controllerMethod],
            data,
            event,
          );

          for (const guard of guards) {
            try {
              const response = await this.guardExecute(guard, executionContext);
              if (!response)
                throw new ForbiddenAccessError(
                  path,
                  guard.constructor?.name ?? 'UnknownGuard',
                );
            } catch (e) {
              return await this.useFilter(e, executionContext);
            }
          }

          let params: any[] = [];
          try {
            params = await this.getParams(
              controllerInstance,
              controllerMethod,
              executionContext,
            );
          } catch (e) {
            return await this.useFilter(e, executionContext);
          }

          let controllerResult: unknown = undefined;

          try {
            controllerResult = await this.controllerExecute(
              controllerInstance,
              controllerInstance[controllerMethod],
              params,
            );
          } catch (e) {
            return await this.useFilter(e, executionContext);
          }

          return controllerResult;
        };

        if (handlerMetadata.type === 'invoke') {
          ipcMain.handle(path, handlerCallback);
        } else {
          ipcMain.on(path, (event, data) => {
            void handlerCallback(event, data);
          });
        }

        DEV_LOGGER(
          `[Electron Injector] Route ${path} has initialized (${handlerMetadata.type})`,
        );
      }
    }
  }

  private async getParams(
    target: any,
    propertyKey: string | symbol,
    executionContext: ExecutionContext,
  ) {
    const params = Reflect.getMetadata(PARAM, target, propertyKey) as
      | Array<string | Function>
      | undefined;

    if (!params) return [];
    return await Promise.all(
      params.map(async (param, index) => {
        if (param === 'ctx') return executionContext;

        if (param === 'event') return executionContext.event;

        if (param === 'payload') {
          const paramTypes = Reflect.getMetadata(
            'design:paramtypes',
            target,
            propertyKey,
          ) as unknown[] | undefined;
          const validationClass = paramTypes?.[index];

          if (typeof validationClass === 'function') {
            const metadata = getMetadataStorage().getTargetValidationMetadatas(
              validationClass as new (...args: any[]) => object,
              '',
              false,
              false,
            );

            if (metadata.length) {
              const validatorObjectInstance = plainToInstance(
                validationClass as Class,
                executionContext.payload,
              );
              const errors = await validate(
                validatorObjectInstance as object,
                this.validationOptions,
              );

              if (errors.length) throw new DataValidationError(errors);

              return validatorObjectInstance;
            }
          }

          return executionContext.payload;
        }

        if (typeof param === 'function') {
          return param(executionContext);
        }

        return undefined;
      }),
    );
  }

  private buildPath(controllerPrefix: string, methodPath: string) {
    const prefix = controllerPrefix.trim();
    const path = methodPath.trim();
    if (prefix && path) return `${prefix}:${path}`;
    if (prefix) return prefix;
    if (path) return path;
    return '';
  }

  private async guardExecute(
    guard: CanActivate,
    executionContext: ExecutionContext,
  ) {
    const guardResult = guard.canActivate(executionContext);
    const result = await this.resolveAsyncValue(guardResult);
    return Boolean(result);
  }

  private async controllerExecute(context: any, target: any, params: any[]) {
    const boundedTarget = target.bind(context);
    let controllerResult: unknown = boundedTarget(...params);

    while (
      controllerResult instanceof Promise ||
      isObservable(controllerResult)
    ) {
      controllerResult = await this.resolveAsyncValue(controllerResult);
    }

    return controllerResult;
  }

  private async resolveAsyncValue<T>(
    value: T | Promise<T> | import('rxjs').Observable<T>,
  ): Promise<T> {
    if (isObservable(value)) {
      return await firstValueFrom(value);
    }
    if (value instanceof Promise) {
      return await value;
    }
    return value;
  }

  private serializeError(error: unknown) {
    if (error instanceof Error) {
      const serializable: Record<string, unknown> = {
        name: error.name,
        message: error.message,
      };
      for (const key of Object.keys(error)) {
        serializable[key] = (error as unknown as Record<string, unknown>)[key];
      }
      if (error instanceof DataValidationError) {
        serializable.errors = error.Errors.map((e) => ({
          property: e.property,
          constraints: e.constraints,
          value: e.value,
        }));
      }
      return serializable;
    }
    return { message: String(error) };
  }

  private async useFilter(error: unknown, executionContext: ExecutionContext) {
    PROD_LOGGER(error);

    for (const [exceptionClass, filterClass] of this.filters) {
      if (!(error instanceof exceptionClass)) continue;

      const filterInstance = this.container.resolve(filterClass);
      const response = (filterInstance as ExceptionFilter).catch(
        error,
        executionContext,
      );
      return await this.resolveAsyncValue(response);
    }

    return { success: false, error: this.serializeError(error) };
  }

  private getHandlerMetadata(target: any): HandlerMetadata | undefined {
    const handlerMetadata = Reflect.getMetadata(HANDLER, target) as
      | HandlerMetadata
      | undefined;
    return handlerMetadata;
  }

  private getGuards(target: any): any[] {
    const guards = Reflect.getMetadata(GUARD, target);
    return guards ?? [];
  }

  private getControllerPrefix(target: any) {
    const prefix = Reflect.getMetadata(CONTROLLER, target);
    if (typeof prefix !== 'string') throw new ControllerIsNotValid(target.name);
    return prefix;
  }

  private getControllerDependencies(target: any) {
    const deps = Reflect.getMetadata('design:paramtypes', target);
    return deps ?? [];
  }
}
