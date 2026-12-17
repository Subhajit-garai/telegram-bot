# --- Build Stage ---
FROM node:lts-alpine AS builder

WORKDIR /usr/src/app

# Copy package files for dependency installation
COPY package.json package-lock.json ./

# Install all dependencies (including devDependencies for building)
RUN npm i

# Copy the rest of the application source code
COPY . .

# Build the application (runs tsc && tsc-alias as per package.json)
RUN npm run build

# --- Production Stage ---
FROM node:lts-alpine

WORKDIR /usr/src/app

# Set environment to production
ENV NODE_ENV=production

# Copy package files for production dependency installation
COPY package.json package-lock.json ./

# Install only production dependencies to keep the image slim
RUN npm i --omit=dev

# Copy the compiled code from the builder stage
COPY --from=builder /usr/src/app/dist ./dist

# Start the application
# We use node directly for better signal handling (SIGTERM, etc.)
CMD ["node", "dist/src/index.js"]
