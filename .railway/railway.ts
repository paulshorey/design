import { defineRailway, project, service } from "railway/iac";

export default defineRailway((ctx) => {
  if (ctx.projectId !== "8804e6de-20bb-4127-a2fa-6357675a2677") {
    throw new Error("This definition must target the Design Railway project.");
  }

  const production = ctx.environmentId === "551eb98c-1d30-4dc6-9f69-5524d363b167";
  const development = ctx.environmentId === "1f410bba-8e4c-43d8-ae53-674a1668bc27";
  if (!production && !development) {
    throw new Error("Select Design's dev or production environment.");
  }

  const web = service("design", {
    source: { repo: "paulshorey/design", branch: production ? "prod" : "main" },
    replicas: 1,
    env: {
      PORT: "3000",
      HOST: "0.0.0.0",
    },
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",
    },
    deploy: {
      healthcheckPath: "/healthz",
      healthcheckTimeout: 30,
      restartPolicyMaxRetries: 5,
    },
  });

  return project("Design", { resources: [web] });
});
