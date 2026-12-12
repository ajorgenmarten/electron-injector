import { ValidationError } from 'class-validator';

export class ElectronInjectorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ProviderNotFound extends ElectronInjectorError {
  constructor(providerName: string) {
    super(`Provider '${providerName}' not found`);
  }
}

export class IsNotExceptionFilter extends ElectronInjectorError {
  constructor(filterName: string) {
    super(
      `Class ${filterName} is not a filter. Please ensure it is decorated with @Catch(...filters)`,
    );
  }
}

export class CircularDependency extends ElectronInjectorError {
  constructor(providerName: string) {
    super(`Circular dependency detected for provider '${providerName}'`);
  }
}

export class ProviderIsNotInjectable extends ElectronInjectorError {
  constructor(providerName: string) {
    super(
      `Provider '${providerName}' is not injectable. Please ensure it is decorated with @Injectable()`,
    );
  }
}

export class ControllerIsNotValid extends ElectronInjectorError {
  constructor(controllerName: string) {
    super(
      `Controller '${controllerName}' is not valid. Please ensure it is decorated with @Controller()`,
    );
  }
}

export class DataValidationError extends ElectronInjectorError {
  private readonly messages: Record<string, string> | undefined;
  private readonly errors: ValidationError[];

  constructor(validationErrors: ValidationError[]) {
    const first = validationErrors[0];
    const constraints = first?.constraints;
    const detail = constraints
      ? Object.values(constraints).join(', ')
      : 'Invalid data';
    super(`Validation failed: ${detail}`);
    this.messages = constraints;
    this.errors = validationErrors;
  }

  get Messages() {
    return this.messages;
  }

  get Errors() {
    return this.errors;
  }
}

export class ForbiddenAccessError extends ElectronInjectorError {
  constructor(path: string, guardName: string) {
    super(`Cannot access "${path}" path, blocked by the guard "${guardName}"`);
  }
}

export class InvalidHandlerPathError extends ElectronInjectorError {
  constructor(controllerName: string, methodName: string) {
    super(
      `Handler "${controllerName}.${methodName}" resolved to an empty IPC channel. Provide a non-empty @Controller() prefix and/or handler path.`,
    );
  }
}
