export {};
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  compose,
  split,
  head,
  nth,
  groupBy,
  map,
  reduce,
  omit,
} = require("ramda");
const NewRelicLambdaLayerPlugin = require("../src/index");
const log = { error: console.error, warning: console.warn, notice: console.log };

class MockService {
  service: string = "mock-service";
  provider: any = { name: "aws", region: "us-east-1" };
  functions: Record<string, any> = {};
  custom: any = {};
  plugins: any[] = [];
  configValidationMode: string = "warn";
  disabledDeprecations: any[] = [];
  getAllFunctions() { return Object.keys(this.functions || {}); }
  getFunction(name: string) { return (this.functions || {})[name]; }
}
class MockServerless {
  service: MockService = new MockService();
  cli: any = null;
  config: any = { servicePath: "/tmp" };
  private _providers: Record<string, any> = {};
  constructor(_config?: any) {}
  setProvider(name: string, provider: any) { this._providers[name] = provider; }
  getProvider(name: string) { return this._providers[name]; }
  getVersion() { return "3.0.0"; }
}
class MockAwsProvider {
  serverless: any;
  options: any;
  request: (...args: any[]) => any;
  constructor(serverless: any, options?: any) {
    this.serverless = serverless;
    this.options = options || {};
    this.request = () => Promise.resolve({});
  }
}
class MockCLI {
  serverless: any;
  constructor(serverless: any) { this.serverless = serverless; }
  log(_msg: any) {}
}
const Serverless = MockServerless;
const AwsProvider = MockAwsProvider;
const CLI = MockCLI;

const fixturesPath = path.resolve(__dirname, "fixtures");

const buildTestCases = () => {
  const testCaseFiles = fs.readdirSync(fixturesPath);
  const testCaseFileType = compose(nth(1), split("."));
  const testCaseContentsFromFiles = reduce((acc: object, fileName: string) => {
    const contents = JSON.parse(
      fs.readFileSync(path.resolve(fixturesPath, fileName))
    );
    const fileType = testCaseFileType(fileName);
    return { ...acc, [fileType]: contents };
  }, {});

  const testCaseFilesByName = groupBy(compose(head, split(".")))(testCaseFiles);
  return map((caseName: string) => {
    const testCaseContents = testCaseContentsFromFiles(
      testCaseFilesByName[caseName]
    );

    return { ...testCaseContents, caseName };
  }, Object.keys(testCaseFilesByName));
};

describe("NewRelicLambdaLayerPlugin", () => {
  const stage = "dev";
  // const commands = [{ lifecycleEvents: ['init', 'run'] }];
  const commands = [];
  const config = { commands, options: { stage }, log };

  describe("run", () => {
    buildTestCases().forEach(({ caseName, input, output }) => {
      it(`generates the correct service configuration: test case ${caseName}`, async () => {
        const serverless = new Serverless(config);
        Object.assign(serverless.service, input);
        serverless.cli = new CLI(serverless);
        serverless.config.servicePath = os.tmpdir();
        serverless.setProvider("aws", new AwsProvider(serverless, config));
        const plugin = new NewRelicLambdaLayerPlugin(serverless, config);

        // mock API-calling methods that would cause timeout...
        plugin.checkForSecretPolicy = jest.fn(() => {});
        plugin.regionPolicyValid = jest.fn(() => true);
        plugin.configureLicenseForExtension = jest.fn(() => {});

        try {
          await plugin.hooks["before:deploy:function:packageFunction"]();
        } catch (err) {}

        expect(
          omit(
            [
              "serverless",
              "package",
              "pluginsData",
              "resources",
              "serviceObject",
            ],
            serverless.service
          )
        ).toEqual(output);
      });
    });
  });
  describe("ingest key functionality", () => {
    it("should use ingest key as license key when provided", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            ingestKey: "test-ingest-key",
            accountId: "12345"
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.retrieveLicenseKey = jest.fn(() => "fallback-license-key");

      await plugin.configureLicenseForExtension();

      expect(plugin.licenseKey).toBe("test-ingest-key");
      expect(plugin.retrieveLicenseKey).not.toHaveBeenCalled();
    });

    it("should fallback to retrieveLicenseKey when no ingest key provided", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            accountId: "12345"
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.retrieveLicenseKey = jest.fn(() => "retrieved-license-key");

      await plugin.configureLicenseForExtension();

      expect(plugin.retrieveLicenseKey).toHaveBeenCalled();
      expect(plugin.licenseKey).toBe("retrieved-license-key");
    });
  });

  describe("API key validation", () => {
    it("should not error when ingestKey is provided but apiKey is missing", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            ingestKey: "test-ingest-key",
            accountId: "12345"
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn(() => {});

      await expect(plugin.hooks["before:deploy:function:packageFunction"]()).resolves.not.toThrow();
    });

    it("should error when neither apiKey nor ingestKey is provided", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            accountId: "12345"
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn(() => {});

      const logErrorSpy = jest.spyOn(plugin.log, 'error');

      await plugin.hooks["before:deploy:function:packageFunction"]();

      expect(logErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining("Please use a valid New Relic API key")
      );
    });
  });

  describe("APM Lambda Mode", () => {
    it("should set NEW_RELIC_APM_LAMBDA_MODE when apm is true (boolean)", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            apiKey: "test-api-key",
            accountId: "12345",
            apm: true
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn(() => {});

      await plugin.hooks["before:deploy:function:packageFunction"]();

      expect(serverless.service.functions.testFunction.environment?.NEW_RELIC_APM_LAMBDA_MODE).toBe("true");
    });

    it("should set NEW_RELIC_APM_LAMBDA_MODE when apm is 'true' (string)", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            apiKey: "test-api-key",
            accountId: "12345",
            apm: "true"
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn(() => {});

      await plugin.hooks["before:deploy:function:packageFunction"]();

      expect(serverless.service.functions.testFunction.environment?.NEW_RELIC_APM_LAMBDA_MODE).toBe("true");
    });

    it("should not set NEW_RELIC_APM_LAMBDA_MODE when apm is false", async () => {
      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        custom: {
          newRelic: {
            apiKey: "test-api-key",
            accountId: "12345",
            apm: false
          }
        },
        functions: {
          testFunction: {
            handler: "index.handler",
            runtime: "nodejs18.x"
          }
        }
      });
      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
      plugin.checkForSecretPolicy = jest.fn(() => {});
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn(() => {});

      await plugin.hooks["before:deploy:function:packageFunction"]();

      expect(serverless.service.functions.testFunction.environment?.NEW_RELIC_APM_LAMBDA_MODE).toBeUndefined();
    });
  });
});
describe("slim layer selection", () => {
    it("selects slim layer when slim=true and both slim & full exist", async () => {
      const stage = "dev";
      const commands: any[] = [];
      const config = { commands, options: { stage }, log };

      const serverless = new Serverless(config);
      Object.assign(serverless.service, {
        service: "test-service",
        plugins: ["serverless-newrelic-lambda-layers"],
        provider: { name: "aws", region: "us-east-1", architecture: "arm64" },
        custom: {
          newRelic: {
            apiKey: "test-api-key",
            accountId: "12345",
            slim: true,
            logLevel: "debug"
          }
        },
        functions: {
          slimFunc: {
            handler: "handler.handler",
            runtime: "nodejs20.x",
            package: { exclude: ["./**"], include: ["handler.js"] }
          }
        }
      });

      serverless.cli = new CLI(serverless);
      serverless.config.servicePath = os.tmpdir();
      serverless.setProvider("aws", new AwsProvider(serverless, config));
      const plugin = new NewRelicLambdaLayerPlugin(serverless, config);

      plugin.checkForSecretPolicy = jest.fn();
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn();

      const fullArn = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicNodeJS20X:999";
      const slimArn = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicNodeJS20X-slim:7";

      const noticeSpy = jest.spyOn(plugin.log, "notice");

      // Provide proper shape expected by getLayerArn (Layers -> LatestMatchingVersion)
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          Layers: [
            {
              LatestMatchingVersion: {
                LayerVersionArn: fullArn,
                CompatibleRuntimes: ["nodejs20.x"],
                CompatibleArchitectures: ["arm64"],
              },
            },
            {
              LatestMatchingVersion: {
                LayerVersionArn: slimArn,
                CompatibleRuntimes: ["nodejs20.x"],
                CompatibleArchitectures: ["arm64"],
              },
            },
          ],
        }),
      });

      await plugin.hooks["before:deploy:function:packageFunction"]();
      const chosenLayer =
        serverless.service.functions.slimFunc.layers?.[0] ||
        serverless.service.provider.layers?.[0];

      expect(chosenLayer).toBeDefined();
      expect(chosenLayer).toMatch(/NewRelicNodeJS20X.*-slim:/);
      expect(serverless.service.functions.slimFunc.handler).toBe("newrelic-lambda-wrapper.handler");
      expect(serverless.service.functions.slimFunc.environment.NEW_RELIC_LAMBDA_HANDLER).toBe("handler.handler");
      expect(
        noticeSpy.mock.calls.some(c =>
          /Using slim layer: arn:aws:lambda:[^:]+:\d+:layer:NewRelicNodeJS20X.*-slim:\d+/.test(String(c[0]))
        )
      ).toBe(true);

      // cleanup
      // @ts-ignore
      delete (global as any).fetch;
    });
  });

  // Focused retry coverage test (no changes to src/index.ts)
  describe("getLayerArn retry catch coverage", () => {
    it("fires warning and retries after first fetch failure", async () => {
      // We must mock the node-fetch module itself because src/index.ts captures its import locally.
      jest.resetModules();

      const fetchMock: any = jest.fn()
        .mockRejectedValueOnce(new Error("synthetic failure"))
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            Layers: [
              {
                LatestMatchingVersion: {
                  LayerVersionArn: "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicNodeJS20X:901",
                  CompatibleArchitectures: ["x86_64"],
                },
              },
            ],
          }),
        });

      // Mock node-fetch before re-requiring plugin
      jest.doMock("node-fetch", () => ({ __esModule: true, default: fetchMock }));

      const stage = "dev";
      const retryConfig = { options: { stage }, log };
      // Minimal fake serverless instance sufficient for getLayerArn
      const fakeServerless: any = {
        getVersion: () => "3.0.0",
        getProvider: () => ({}),
        service: {
          service: "retry-catch-test",
          custom: { newRelic: { accountId: "12345", apiKey: "abc" } },
          provider: { name: "aws", region: "us-east-1", runtime: "nodejs20.x" },
          functions: { tempFn: { handler: "handler.handler", runtime: "nodejs20.x" } },
          getAllFunctions: () => ["tempFn"],
          getFunction: (name: string) => fakeServerless.service.functions[name],
        },
      };
      const Plugin = require("../src/index");
      const plugin = new Plugin(fakeServerless, retryConfig);
      plugin.checkForSecretPolicy = jest.fn();
      plugin.regionPolicyValid = jest.fn(() => true);
      plugin.configureLicenseForExtension = jest.fn();

      const warnSpy = jest.spyOn(plugin.log, "warning");

      jest.useFakeTimers();
      const arnPromise = (plugin as any).getLayerArn("nodejs20.x");
      // Allow promise chain to enter catch and schedule retry timeout
      await Promise.resolve();
      jest.advanceTimersByTime(1000);
      const arn = await arnPromise;
      jest.useRealTimers();

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenCalledWith(
        "New Relic layers API request failed, retrying in 1 second..."
      );
      expect(arn).toBe(
        "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicNodeJS20X:901"
      );

      // Cleanup mocks so other tests are unaffected
      jest.dontMock("node-fetch");
    });
  });

describe("appName config", () => {
  const stage = "dev";
  const commands: any[] = [];
  const config = { commands, options: { stage }, log };

  it("sets NEW_RELIC_APP_NAME from appName config string", async () => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, {
      service: "test-service",
      custom: {
        newRelic: {
          apiKey: "test-api-key",
          accountId: "12345",
          appName: "my-custom-app-name",
        },
      },
      functions: {
        testFunction: { handler: "index.handler", runtime: "nodejs18.x" },
      },
    });
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    expect(
      serverless.service.functions.testFunction.environment.NEW_RELIC_APP_NAME
    ).toBe("my-custom-app-name");
  });

  it("function-level NEW_RELIC_APP_NAME takes precedence over appName config", async () => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, {
      service: "test-service",
      custom: {
        newRelic: {
          apiKey: "test-api-key",
          accountId: "12345",
          appName: "config-app-name",
        },
      },
      functions: {
        testFunction: {
          handler: "index.handler",
          runtime: "nodejs18.x",
          environment: { NEW_RELIC_APP_NAME: "function-level-app-name" },
        },
      },
    });
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    expect(
      serverless.service.functions.testFunction.environment.NEW_RELIC_APP_NAME
    ).toBe("function-level-app-name");
  });

  it("function-level NEW_RELIC_ACCOUNT_ID takes precedence over accountId config", async () => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, {
      service: "test-service",
      custom: {
        newRelic: {
          apiKey: "test-api-key",
          accountId: "12345",
        },
      },
      functions: {
        testFunction: {
          handler: "index.handler",
          runtime: "nodejs18.x",
          environment: { NEW_RELIC_ACCOUNT_ID: "99999" },
        },
      },
    });
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    expect(
      serverless.service.functions.testFunction.environment.NEW_RELIC_ACCOUNT_ID
    ).toBe("99999");
  });

  it("defaults NEW_RELIC_APP_NAME to function key when appName is not set", async () => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, {
      service: "test-service",
      custom: {
        newRelic: {
          apiKey: "test-api-key",
          accountId: "12345",
        },
      },
      functions: {
        myFunction: { handler: "index.handler", runtime: "nodejs18.x" },
      },
    });
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    expect(
      serverless.service.functions.myFunction.environment.NEW_RELIC_APP_NAME
    ).toBe("myFunction");
  });
});

describe("javaAgent support", () => {
  const stage = "dev";
  const commands: any[] = [];
  const config = { commands, options: { stage }, log };

  const javaService = (javaAgentVal?: boolean) => ({
    service: "java-test-service",
    plugins: ["serverless-newrelic-lambda-layers"],
    provider: { name: "aws", region: "us-east-1" },
    custom: {
      newRelic: {
        apiKey: "test-api-key",
        accountId: "12345",
        ...(javaAgentVal !== undefined ? { javaAgent: javaAgentVal } : {}),
      },
    },
    functions: {
      javaFn: { handler: "com.example.Handler::handleRequest", runtime: "java21" },
    },
  });

  const regularLayerArn = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicJava21:28";
  const agentLayerArn   = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicAgentJava:12";

  const mockFetch = (arns: Array<{ LayerName: string; LayerVersionArn: string }>) => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        Layers: arns.map(({ LayerName, LayerVersionArn }) => ({
          LayerName,
          LatestMatchingVersion: { LayerVersionArn },
        })),
      }),
    });
  };

  afterEach(() => { delete (global as any).fetch; });

  it("sets AWS_LAMBDA_EXEC_WRAPPER and skips NEW_RELIC_LAMBDA_HANDLER when javaAgent is true", async () => {
    mockFetch([{ LayerName: "NewRelicAgentJava", LayerVersionArn: agentLayerArn }]);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, javaService(true));
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.javaFn;
    expect(fn.environment.AWS_LAMBDA_EXEC_WRAPPER).toBe("/opt/newrelic-java-handler");
    expect(fn.environment.NEW_RELIC_LAMBDA_HANDLER).toBeUndefined();
    expect(fn.handler).toBe("com.example.Handler::handleRequest");
  });

  it("sets NEW_RELIC_LAMBDA_HANDLER and wraps handler when javaAgent is not set", async () => {
    mockFetch([{ LayerName: "NewRelicJava21", LayerVersionArn: regularLayerArn }]);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, javaService());
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.javaFn;
    expect(fn.environment.NEW_RELIC_LAMBDA_HANDLER).toBe("com.example.Handler::handleRequest");
    expect(fn.environment.AWS_LAMBDA_EXEC_WRAPPER).toBeUndefined();
    expect(fn.handler).toBe("com.newrelic.java.HandlerWrapper::handleRequest");
  });

  it("selects NewRelicAgent layer when javaAgent is true", async () => {
    mockFetch([
      { LayerName: "NewRelicJava21",   LayerVersionArn: regularLayerArn },
      { LayerName: "NewRelicAgentJava", LayerVersionArn: agentLayerArn },
    ]);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, javaService(true));
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.javaFn;
    const chosen = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(chosen).toBe(agentLayerArn);
  });

  it("excludes NewRelicAgent layer when javaAgent is not set", async () => {
    mockFetch([
      { LayerName: "NewRelicJava21",   LayerVersionArn: regularLayerArn },
      { LayerName: "NewRelicAgentJava", LayerVersionArn: agentLayerArn },
    ]);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, javaService());
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.javaFn;
    const chosen = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(chosen).toBe(regularLayerArn);
  });
});

describe("per-function log control", () => {
  const stage = "dev";
  const commands: any[] = [];
  const config = { commands, options: { stage }, log };

  const makeServerless = (newRelicConfig: any, functions: any) => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, {
      service: "log-control-test",
      custom: { newRelic: { apiKey: "test-key", accountId: "12345", ...newRelicConfig } },
      functions: JSON.parse(JSON.stringify(functions)),
    });
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));
    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});
    return { serverless, plugin };
  };

  const twoFunctions = {
    funcA: { handler: "index.handler", runtime: "nodejs18.x" },
    funcB: { handler: "index.handler", runtime: "nodejs18.x" },
  };

  describe("SEND_FUNCTION_LOGS", () => {
    it("leaves env var unset when no log config provided", async () => {
      const { serverless, plugin } = makeServerless({}, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment?.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBeUndefined();
      expect(serverless.service.functions.funcB.environment?.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBeUndefined();
    });

    it("sets true for all functions when enableFunctionLogs is boolean true", async () => {
      const { serverless, plugin } = makeServerless({ enableFunctionLogs: true }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
    });

    it("sets true for all functions when sendFunctionLogs is boolean true (alias)", async () => {
      const { serverless, plugin } = makeServerless({ sendFunctionLogs: true }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
    });

    it("sets true only for listed function when enableFunctionLogs is a list", async () => {
      const { serverless, plugin } = makeServerless({ enableFunctionLogs: ["funcA"] }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment?.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBeUndefined();
    });

    it("sets true only for listed function when sendFunctionLogs is a list (alias)", async () => {
      const { serverless, plugin } = makeServerless({ sendFunctionLogs: ["funcA"] }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment?.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBeUndefined();
    });

    it("disable list beats global boolean — listed function gets false, others get true", async () => {
      const { serverless, plugin } = makeServerless(
        { enableFunctionLogs: true, disableFunctionLogs: ["funcA"] },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
    });

    it("disable list beats enable list when same function appears in both", async () => {
      const { serverless, plugin } = makeServerless(
        { enableFunctionLogs: ["funcA"], disableFunctionLogs: ["funcA"] },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("false");
    });

    it("inline override false beats global boolean true", async () => {
      const { serverless, plugin } = makeServerless(
        { enableFunctionLogs: true },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { enableFunctionLogs: false } },
          funcB: { handler: "index.handler", runtime: "nodejs18.x" },
        }
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
    });

    it("inline override true beats disable list", async () => {
      const { serverless, plugin } = makeServerless(
        { disableFunctionLogs: ["funcA"] },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { enableFunctionLogs: true } },
          funcB: { handler: "index.handler", runtime: "nodejs18.x" },
        }
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
    });

    it("inline array on function level logs warning and falls through to global config", async () => {
      const { serverless, plugin } = makeServerless(
        { enableFunctionLogs: true },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { enableFunctionLogs: ["funcA"] } },
        }
      );
      const warnSpy = jest.spyOn(plugin.log, "warning");
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("enableFunctionLogs on function"));
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
    });
  });

  describe("SEND_EXTENSION_LOGS", () => {
    it("sets true for all functions when sendExtensionLogs is boolean true", async () => {
      const { serverless, plugin } = makeServerless({ sendExtensionLogs: true }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
    });

    it("sets true only for listed function when sendExtensionLogs is a list", async () => {
      const { serverless, plugin } = makeServerless({ sendExtensionLogs: ["funcA"] }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment?.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBeUndefined();
    });

    it("disable list beats global boolean for extension logs", async () => {
      const { serverless, plugin } = makeServerless(
        { sendExtensionLogs: true, disableExtensionLogs: ["funcA"] },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
    });

    it("disable list beats enable list for extension logs when same function appears in both", async () => {
      const { serverless, plugin } = makeServerless(
        { sendExtensionLogs: ["funcA"], disableExtensionLogs: ["funcA"] },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("false");
    });

    it("inline override false beats global boolean true for extension logs", async () => {
      const { serverless, plugin } = makeServerless(
        { sendExtensionLogs: true },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { sendExtensionLogs: false } },
          funcB: { handler: "index.handler", runtime: "nodejs18.x" },
        }
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
    });

    it("inline override true beats disable list for extension logs", async () => {
      const { serverless, plugin } = makeServerless(
        { disableExtensionLogs: ["funcA"] },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { sendExtensionLogs: true } },
          funcB: { handler: "index.handler", runtime: "nodejs18.x" },
        }
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
    });

    it("inline array on function level logs warning and falls through to global config for extension logs", async () => {
      const { serverless, plugin } = makeServerless(
        { sendExtensionLogs: true },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { sendExtensionLogs: ["funcA"] } },
        }
      );
      const warnSpy = jest.spyOn(plugin.log, "warning");
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("sendExtensionLogs on function"));
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
    });
  });

  describe("SEND_PLATFORM_LOGS", () => {
    it("sets true for all functions when sendPlatformLogs is boolean true", async () => {
      const { serverless, plugin } = makeServerless({ sendPlatformLogs: true }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });

    it("sets true only for listed function when sendPlatformLogs is a list", async () => {
      const { serverless, plugin } = makeServerless({ sendPlatformLogs: ["funcA"] }, twoFunctions);
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment?.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBeUndefined();
    });

    it("disable list beats global boolean for platform logs", async () => {
      const { serverless, plugin } = makeServerless(
        { sendPlatformLogs: true, disablePlatformLogs: ["funcA"] },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });

    it("disable list beats enable list for platform logs when same function appears in both", async () => {
      const { serverless, plugin } = makeServerless(
        { sendPlatformLogs: ["funcA"], disablePlatformLogs: ["funcA"] },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("false");
    });

    it("inline override false beats global boolean true for platform logs", async () => {
      const { serverless, plugin } = makeServerless(
        { sendPlatformLogs: true },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { sendPlatformLogs: false } },
          funcB: { handler: "index.handler", runtime: "nodejs18.x" },
        }
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });

    it("inline override true beats disable list for platform logs", async () => {
      const { serverless, plugin } = makeServerless(
        { disablePlatformLogs: ["funcA"] },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { sendPlatformLogs: true } },
          funcB: { handler: "index.handler", runtime: "nodejs18.x" },
        }
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });

    it("inline array on function level logs warning and falls through to global config for platform logs", async () => {
      const { serverless, plugin } = makeServerless(
        { sendPlatformLogs: true },
        {
          funcA: { handler: "index.handler", runtime: "nodejs18.x", newRelic: { sendPlatformLogs: ["funcA"] } },
        }
      );
      const warnSpy = jest.spyOn(plugin.log, "warning");
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("sendPlatformLogs on function"));
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });
  });

  describe("cross-type independence", () => {
    it("all three log types are controlled independently", async () => {
      const { serverless, plugin } = makeServerless(
        {
          enableFunctionLogs: ["funcA"],
          sendExtensionLogs: ["funcB"],
          sendPlatformLogs: true,
          disablePlatformLogs: ["funcA"],
        },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      // funcA: FUNC=true, EXT=unset, PLAT=false
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
      expect(serverless.service.functions.funcA.environment?.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBeUndefined();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("false");
      // funcB: FUNC=unset, EXT=true, PLAT=true
      expect(serverless.service.functions.funcB.environment?.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBeUndefined();
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });

    it("all three booleans true with all three disable lists on same function", async () => {
      const { serverless, plugin } = makeServerless(
        {
          enableFunctionLogs: true,
          sendExtensionLogs: true,
          sendPlatformLogs: true,
          disableFunctionLogs: ["funcA"],
          disableExtensionLogs: ["funcA"],
          disablePlatformLogs: ["funcA"],
        },
        twoFunctions
      );
      await plugin.hooks["before:deploy:function:packageFunction"]();
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("false");
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("false");
      expect(serverless.service.functions.funcA.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("false");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_FUNCTION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_EXTENSION_LOGS).toBe("true");
      expect(serverless.service.functions.funcB.environment.NEW_RELIC_EXTENSION_SEND_PLATFORM_LOGS).toBe("true");
    });
  });
});

describe("ruby4.0 support", () => {
  const stage = "dev";
  const commands: any[] = [];
  const config = { commands, options: { stage }, log };

  const rubyService = (runtime = "ruby4.0") => ({
    service: "ruby-test-service",
    plugins: ["serverless-newrelic-lambda-layers"],
    provider: { name: "aws", region: "us-east-1" },
    custom: {
      newRelic: {
        apiKey: "test-api-key",
        accountId: "12345",
      },
    },
    functions: {
      rubyFn: { handler: "app.lambda_handler", runtime },
    },
  });

  const layerArn = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicRuby40:5";
  const layerArnArm64 = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicRuby40ARM64:5";

  const mockFetch = (arn: string) => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        Layers: [{ LayerName: "NewRelicRuby40", LatestMatchingVersion: { LayerVersionArn: arn } }],
      }),
    });
  };

  afterEach(() => { delete (global as any).fetch; });

  it("attaches the ruby4.0 layer and wraps the handler", async () => {
    mockFetch(layerArn);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, rubyService());
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.rubyFn;
    const chosenLayer = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];

    expect(chosenLayer).toBe(layerArn);
    expect(fn.handler).toBe("newrelic_lambda_wrapper.handler");
    expect(fn.environment.NEW_RELIC_LAMBDA_HANDLER).toBe("app.lambda_handler");
  });

  it("sets NEW_RELIC_ACCOUNT_ID env var for ruby4.0 function", async () => {
    mockFetch(layerArn);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, rubyService());
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.rubyFn;
    expect(fn.environment.NEW_RELIC_ACCOUNT_ID).toBe("12345");
  });

  it("attaches the arm64 ruby4.0 layer for arm64 architecture", async () => {
    mockFetch(layerArnArm64);

    const serverless = new Serverless(config);
    Object.assign(serverless.service, {
      ...rubyService(),
      provider: { name: "aws", region: "us-east-1", architecture: "arm64" },
    });
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});

    await plugin.hooks["before:deploy:function:packageFunction"]();

    const fn = serverless.service.functions.rubyFn;
    const chosenLayer = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(chosenLayer).toBe(layerArnArm64);
  });
});

describe("java25 support", () => {
  const stage = "dev";
  const commands: any[] = [];
  const config = { commands, options: { stage }, log };

  const javaService = (extra: any = {}) => ({
    service: "java25-test-service",
    plugins: ["serverless-newrelic-lambda-layers"],
    provider: { name: "aws", region: "us-east-1", ...extra },
    custom: {
      newRelic: {
        apiKey: "test-api-key",
        accountId: "12345",
      },
    },
    functions: {
      javaFn: { handler: "com.example.Handler::handleRequest", runtime: "java25" },
    },
  });

  const layerArn = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicJava25:3";
  const layerArnArm64 = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicJava25ARM64:3";

  // getLayerArn is stubbed so these tests never call the live layers API.
  const runPlugin = async (service: any, arn: string) => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, service);
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});
    const getLayerArn = jest.fn(async () => arn);
    (plugin as any).getLayerArn = getLayerArn;

    await plugin.hooks["before:deploy:function:packageFunction"]();
    return { serverless, getLayerArn };
  };

  it("accepts java25, attaches the layer and wraps the handler", async () => {
    const { serverless, getLayerArn } = await runPlugin(javaService(), layerArn);

    const fn = serverless.service.functions.javaFn;
    const chosenLayer = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(getLayerArn).toHaveBeenCalledWith("java25", undefined);
    expect(chosenLayer).toBe(layerArn);
    expect(fn.handler).toBe("com.newrelic.java.HandlerWrapper::handleRequest");
    expect(fn.environment.NEW_RELIC_LAMBDA_HANDLER).toBe("com.example.Handler::handleRequest");
  });

  it("requests the arm64 layer for java25 on arm64", async () => {
    const { serverless, getLayerArn } = await runPlugin(
      javaService({ architecture: "arm64" }),
      layerArnArm64
    );

    const fn = serverless.service.functions.javaFn;
    const chosenLayer = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(getLayerArn).toHaveBeenCalledWith("java25", "arm64");
    expect(chosenLayer).toBe(layerArnArm64);
  });
});

describe("nodejs26.x support", () => {
  const stage = "dev";
  const commands: any[] = [];
  const config = { commands, options: { stage }, log };

  const nodeService = (extra: any = {}) => ({
    service: "nodejs26-test-service",
    plugins: ["serverless-newrelic-lambda-layers"],
    provider: { name: "aws", region: "us-east-1", ...extra },
    custom: {
      newRelic: {
        apiKey: "test-api-key",
        accountId: "12345",
      },
    },
    functions: {
      nodeFn: { handler: "handler.handler", runtime: "nodejs26.x" },
    },
  });

  const layerArn = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicNodeJS26X:2";
  const layerArnArm64 = "arn:aws:lambda:us-east-1:451483290750:layer:NewRelicNodeJS26XARM64:2";

  // getLayerArn is stubbed so these tests never call the live layers API.
  const runPlugin = async (service: any, arn: string) => {
    const serverless = new Serverless(config);
    Object.assign(serverless.service, service);
    serverless.cli = new CLI(serverless);
    serverless.config.servicePath = os.tmpdir();
    serverless.setProvider("aws", new AwsProvider(serverless, config));

    const plugin = new NewRelicLambdaLayerPlugin(serverless, config);
    plugin.checkForSecretPolicy = jest.fn(() => {});
    plugin.regionPolicyValid = jest.fn(() => true);
    plugin.configureLicenseForExtension = jest.fn(() => {});
    const getLayerArn = jest.fn(async () => arn);
    (plugin as any).getLayerArn = getLayerArn;

    await plugin.hooks["before:deploy:function:packageFunction"]();
    return { serverless, getLayerArn };
  };

  it("accepts nodejs26.x, attaches the layer and wraps the handler", async () => {
    const { serverless, getLayerArn } = await runPlugin(nodeService(), layerArn);

    const fn = serverless.service.functions.nodeFn;
    const chosenLayer = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(getLayerArn).toHaveBeenCalledWith("nodejs26.x", undefined);
    expect(chosenLayer).toBe(layerArn);
    expect(fn.handler).toBe("newrelic-lambda-wrapper.handler");
    expect(fn.environment.NEW_RELIC_LAMBDA_HANDLER).toBe("handler.handler");
  });

  it("requests the arm64 layer for nodejs26.x on arm64", async () => {
    const { serverless, getLayerArn } = await runPlugin(
      nodeService({ architecture: "arm64" }),
      layerArnArm64
    );

    const fn = serverless.service.functions.nodeFn;
    const chosenLayer = fn.layers?.[0] ?? serverless.service.provider.layers?.[0];
    expect(getLayerArn).toHaveBeenCalledWith("nodejs26.x", "arm64");
    expect(chosenLayer).toBe(layerArnArm64);
  });
});
