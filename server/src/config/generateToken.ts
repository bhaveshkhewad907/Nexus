import jwt from "jsonwebtoken";

export const generateToken = (id: string) => {
  // Ensure you add JWT_SECRET to your .env file!
  return jwt.sign({ id }, process.env.JWT_SECRET as string, {
    expiresIn: "30d",
  });
};
