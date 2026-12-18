import "dotenv/config";
import { app, firebaseServices } from "./app.js";
import { WebhookDeliveryService } from "./services/webhook-delivery.service.js";

const port = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

app.listen(port, () => {
  console.info(`Backend listening on port ${port}`);
  const masterSecret = process.env.WEBHOOK_SIGNING_SECRET;
  if (firebaseServices && masterSecret && masterSecret.length >= 32) {
    const deliveryService = new WebhookDeliveryService(
      firebaseServices.firestore,
      masterSecret,
    );
    setInterval(() => {
      void deliveryService.dispatchDue().catch((error: unknown) => {
        console.error(
          "Webhook delivery cycle failed",
          error instanceof Error ? error.name : "UnknownError",
        );
      });
    }, 5_000);
    void deliveryService.dispatchDue().catch((error: unknown) => {
      console.error(
        "Webhook delivery cycle failed",
        error instanceof Error ? error.name : "UnknownError",
      );
    });
  }
});
