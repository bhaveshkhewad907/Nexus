import { NextFunction, Request, Response } from "express";
import { ZodType } from "zod";
import { sendApiError } from "../lib/apiError";

type RequestLocation = "body" | "params" | "query";

interface RequestSchemas {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

interface ValidationIssue {
  path: string;
  message: string;
}

export const validateRequest =
  (schemas: RequestSchemas) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const parsedValues: Partial<Record<RequestLocation, unknown>> = {};
    const validationIssues: ValidationIssue[] = [];

    for (const location of Object.keys(schemas) as RequestLocation[]) {
      const schema = schemas[location];

      if (!schema) {
        continue;
      }

      const result = schema.safeParse(req[location]);

      if (!result.success) {
        validationIssues.push(
          ...result.error.issues.map((issue) => ({
            path: [location, ...issue.path].map(String).join("."),
            message: issue.message,
          })),
        );
        continue;
      }

      parsedValues[location] = result.data;
    }

    if (validationIssues.length > 0) {
      sendApiError(
        res,
        400,
        "VALIDATION_FAILED",
        "Request validation failed",
        validationIssues,
      );
      return;
    }

    if (parsedValues.body !== undefined) {
      req.body = parsedValues.body;
    }

    if (parsedValues.params !== undefined) {
      req.params = parsedValues.params as Request["params"];
    }

    // Express 5 exposes req.query through a getter. Store the parsed version in
    // res.locals rather than attempting to overwrite that read-only property.
    res.locals.validatedQuery = parsedValues.query ?? req.query;
    next();
  };
