import axios from "axios";

interface ApiErrorPayload {
  message?: string;
  errors?: Array<{ message?: string }>;
  error?: {
    code?: string;
    message?: string;
    details?: Array<{ message?: string }>;
    requestId?: string;
  };
}

export function getErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (axios.isAxiosError<ApiErrorPayload>(error)) {
    return (
      error.response?.data?.error?.details?.[0]?.message ||
      error.response?.data?.error?.message ||
      error.response?.data?.errors?.[0]?.message ||
      error.response?.data?.message ||
      error.message ||
      fallback
    );
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return fallback;
}
