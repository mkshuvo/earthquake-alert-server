FROM docker.io/library/node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

WORKDIR /app

COPY package*.json ./

RUN npm install

COPY .env* ./
COPY . .

RUN npm run build

EXPOSE 6000

CMD [ "npm", "run", "start:prod" ]