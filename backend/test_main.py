import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import create_app


class EkonApiTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        database = Path(self.temp_dir.name) / "test.db"
        self.client = TestClient(create_app(f"sqlite:///{database.as_posix()}"))
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.temp_dir.cleanup()

    def create_product(self, code="78910001", price_cents=2490):
        response = self.client.post("/api/products", json={
            "code": code, "name": "Arroz Tipo 1", "detail": "5 kg",
            "category": "Mercearia", "price_cents": price_cents,
        })
        self.assertEqual(response.status_code, 201)
        return response.json()

    def test_product_creation_and_search(self):
        product = self.create_product()
        self.assertEqual(len(self.client.get("/api/products?q=78910001").json()), 1)
        self.assertEqual(self.client.get(f"/api/products/{product['id']}").json(), product)
        self.assertEqual(self.client.get("/api/products/999").status_code, 404)
        self.assertEqual(self.client.get("/api/products?q=feijao").json(), [])
        duplicate = self.client.post("/api/products", json={
            "code": "78910001", "name": "Outro", "price_cents": 100,
        })
        self.assertEqual(duplicate.status_code, 409)

    def test_frontend_and_health_are_served_by_api(self):
        self.assertIn("Ekon", self.client.get("/").text)
        self.assertEqual(self.client.get("/app.js").status_code, 200)
        self.assertEqual(self.client.get("/styles.css").status_code, 200)
        self.assertEqual(self.client.get("/api/health").json(), {"status": "ok"})

    def test_sale_uses_catalog_price_and_preserves_snapshot(self):
        product = self.create_product()
        response = self.client.post("/api/sales", json={
            "items": [{"product_id": product["id"], "quantity": 2}],
            "discount_cents": 200,
            "payment_method": "Pix",
            "customer_name": "Cliente teste",
            "total_cents": 1,
        })
        self.assertEqual(response.status_code, 201)
        sale = response.json()
        self.assertEqual(sale["subtotal_cents"], 4980)
        self.assertEqual(sale["total_cents"], 4780)
        self.assertEqual(sale["items"][0]["unit_price_cents"], 2490)
        self.assertEqual(self.client.get(f"/api/sales/{sale['id']}").json(), sale)
        self.assertEqual(self.client.get("/api/sales").json()[0]["id"], sale["id"])

    def test_invalid_sales_do_not_persist(self):
        product = self.create_product()
        base = {"items": [{"product_id": product["id"], "quantity": 1}], "payment_method": "Dinheiro"}
        self.assertEqual(self.client.post("/api/sales", json={**base, "discount_cents": 3000}).status_code, 422)
        self.assertEqual(self.client.post("/api/sales", json={**base, "items": base["items"] * 2}).status_code, 422)
        self.assertEqual(self.client.post("/api/sales", json={**base, "items": [{"product_id": 999, "quantity": 1}]}).status_code, 422)
        self.assertEqual(self.client.post("/api/sales", json={**base, "items": []}).status_code, 422)
        self.assertEqual(self.client.get("/api/sales/1").status_code, 404)

    def test_retry_does_not_duplicate_sale(self):
        product = self.create_product()
        payload = {
            "request_key": "retry-test-1",
            "items": [{"product_id": product["id"], "quantity": 1}],
            "payment_method": "Pix",
        }
        first = self.client.post("/api/sales", json=payload)
        second = self.client.post("/api/sales", json=payload)
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(first.json()["id"], second.json()["id"])
        self.assertEqual(len(self.client.get("/api/sales").json()), 1)
        changed = self.client.post("/api/sales", json={**payload, "discount_cents": 10})
        self.assertEqual(changed.status_code, 409)


if __name__ == "__main__":
    unittest.main()
