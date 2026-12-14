/** Pure typosquat detection against a short list of very popular packages per ecosystem. */
import type { Ecosystem } from "./dependencies.ts";

const POPULAR: Readonly<Partial<Record<Ecosystem, ReadonlyArray<string>>>> = {
  npm: [
    "react",
    "preact",
    "react-dom",
    "react-router",
    "react-router-dom",
    "next",
    "vue",
    "svelte",
    "angular",
    "express",
    "koa",
    "fastify",
    "hono",
    "lodash",
    "lodash-es",
    "underscore",
    "axios",
    "node-fetch",
    "got",
    "request",
    "chalk",
    "commander",
    "yargs",
    "debug",
    "dotenv",
    "moment",
    "dayjs",
    "date-fns",
    "uuid",
    "nanoid",
    "classnames",
    "clsx",
    "typescript",
    "eslint",
    "prettier",
    "webpack",
    "vite",
    "rollup",
    "esbuild",
    "babel-core",
    "jest",
    "vitest",
    "mocha",
    "chai",
    "sinon",
    "zod",
    "yup",
    "joi",
    "ajv",
    "mongoose",
    "mongodb",
    "pg",
    "mysql",
    "mysql2",
    "redis",
    "ioredis",
    "sequelize",
    "prisma",
    "knex",
    "jsonwebtoken",
    "bcrypt",
    "bcryptjs",
    "passport",
    "cors",
    "helmet",
    "body-parser",
    "cookie-parser",
    "multer",
    "socket.io",
    "ws",
    "rxjs",
    "tslib",
    "core-js",
    "regenerator-runtime",
    "semver",
    "glob",
    "minimatch",
    "rimraf",
    "mkdirp",
    "fs-extra",
    "cross-env",
    "cross-spawn",
    "colors",
    "color",
    "inquirer",
    "ora",
    "execa",
    "zx",
    "nodemon",
    "ts-node",
    "tsx",
    "tailwindcss",
    "postcss",
    "autoprefixer",
    "sass",
    "styled-components",
    "graphql",
    "apollo-server",
    "openai",
    "stripe",
    "aws-sdk",
    "firebase",
    "electron",
    "puppeteer",
    "playwright",
    "cheerio",
    "jquery",
    "bootstrap",
    "three",
    "d3",
    "chart.js",
    "immer",
    "redux",
    "zustand",
    "mobx",
    "async",
    "bluebird",
    "qs",
    "querystring",
    "form-data",
    "mime",
    "yaml",
    "js-yaml",
    "xml2js",
    "marked",
    "highlight.js",
    "sharp",
    "jimp",
    "winston",
    "pino",
    "morgan",
    "effect",
  ],
  PyPI: [
    "requests",
    "urllib3",
    "numpy",
    "pandas",
    "scipy",
    "matplotlib",
    "seaborn",
    "scikit-learn",
    "tensorflow",
    "torch",
    "keras",
    "django",
    "flask",
    "fastapi",
    "starlette",
    "uvicorn",
    "gunicorn",
    "celery",
    "redis",
    "sqlalchemy",
    "psycopg2",
    "psycopg2-binary",
    "pymongo",
    "boto3",
    "botocore",
    "pydantic",
    "attrs",
    "click",
    "typer",
    "rich",
    "pytest",
    "tox",
    "black",
    "flake8",
    "mypy",
    "ruff",
    "pillow",
    "opencv-python",
    "beautifulsoup4",
    "lxml",
    "selenium",
    "scrapy",
    "aiohttp",
    "httpx",
    "jinja2",
    "pyyaml",
    "toml",
    "setuptools",
    "wheel",
    "pip",
    "six",
    "python-dateutil",
    "pytz",
    "cryptography",
    "pyjwt",
    "paramiko",
    "openai",
    "anthropic",
    "langchain",
    "transformers",
    "colorama",
    "tqdm",
    "jupyter",
    "ipython",
  ],
};

/** Damerau–Levenshtein distance (optimal string alignment), capped for speed. */
export const editDistance = (left: string, right: string): number => {
  if (Math.abs(left.length - right.length) > 2) {
    return 3;
  }
  // One flat (rows × cols) table; `at` reads 0 outside it, which never wins a `min`.
  const cols = right.length + 1;
  const table = Array.from({ length: (left.length + 1) * cols }, () => 0);
  const at = (i: number, j: number) => table[i * cols + j] ?? 0;
  for (let i = 0; i <= left.length; i += 1) {
    table[i * cols] = i;
  }
  for (let j = 0; j <= right.length; j += 1) {
    table[j] = j;
  }
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      table[i * cols + j] = best;
    }
  }
  return at(left.length, right.length);
};

const squash = (name: string) => name.toLowerCase().replaceAll(/[-_.]/g, "");

/**
 * Pure: the popular package a new dependency name imitates, if any. Flags one-edit
 * misspellings (`raect`) and separator tricks (`react_dom`), but never a popular name itself.
 */
export const typosquatTarget = (ecosystem: Ecosystem, name: string): string | undefined => {
  const popular = POPULAR[ecosystem] ?? [];
  const lower = name.toLowerCase();
  const bare = lower.replace(/^@[^/]+\//, "");
  if (popular.includes(lower) || popular.includes(bare) || bare.length < 4) {
    return undefined;
  }
  return popular.find(
    (target) =>
      target.length >= 4 &&
      (squash(target) === squash(bare) ? bare !== target : editDistance(bare, target) === 1),
  );
};
