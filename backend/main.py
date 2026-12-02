from contextlib import asynccontextmanager
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import field_validator
from sqlalchemy import UniqueConstraint
from sqlalchemy.exc import IntegrityError
from sqlmodel import Field, Relationship, Session, SQLModel, create_engine, select
from fastapi.staticfiles import StaticFiles


ROOT = Path(__file__).resolve().parent.parent


class Business(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    name: str


class Product(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("business_id", "code"),)

    id: int | None = Field(default=None, primary_key=True)
    business_id: int = Field(foreign_key="business.id", index=True)
    code: str = Field(index=True)
    name: str = Field(index=True)
    detail: str = ""
    category: str = "Geral"
    price_cents: int = Field(ge=0)
    active: bool = True


class Sale(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    business_id: int = Field(foreign_key="business.id", index=True)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    customer_name: str = "Consumidor final"
    payment_method: str
    subtotal_cents: int
    discount_cents: int
    total_cents: int
    items: list["SaleItem"] = Relationship(back_populates="sale")


class SaleItem(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    sale_id: int = Field(foreign_key="sale.id", index=True)
    product_id: int = Field(foreign_key="product.id")
    product_name: str
    quantity: int
    unit_price_cents: int
    line_total_cents: int
    sale: Sale | None = Relationship(back_populates="items")


class SaleSubmission(SQLModel, table=True):
    __table_args__ = (UniqueConstraint("business_id", "request_key"),)

    id: int | None = Field(default=None, primary_key=True)
    business_id: int = Field(foreign_key="business.id")
    request_key: str
    payload_hash: str
    sale_id: int = Field(foreign_key="sale.id")


class ProductCreate(SQLModel):
    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=160)
    detail: str = Field(default="", max_length=160)
    category: str = Field(default="Geral", max_length=80)
    price_cents: int = Field(ge=0)

    @field_validator("code", "name", "category")
    @classmethod
    def not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Campo obrigatorio")
        return value


class ProductPublic(ProductCreate):
    id: int
    active: bool


class SaleLineCreate(SQLModel):
    product_id: int
    quantity: int = Field(gt=0, le=999)


class SaleCreate(SQLModel):
    items: list[SaleLineCreate] = Field(min_length=1)
    discount_cents: int = Field(default=0, ge=0)
    payment_method: Literal["Dinheiro", "Pix", "Débito", "Crédito"]
    customer_name: str = Field(default="Consumidor final", max_length=160)
    request_key: str | None = Field(default=None, min_length=1, max_length=80)

    @field_validator("customer_name")
    @classmethod
    def default_customer(cls, value: str) -> str:
        return value.strip() or "Consumidor final"


class SaleItemPublic(SQLModel):
    product_id: int
    product_name: str
    quantity: int
    unit_price_cents: int
    line_total_cents: int


class SalePublic(SQLModel):
    id: int
    created_at: datetime
    customer_name: str
    payment_method: str
    subtotal_cents: int
    discount_cents: int
    total_cents: int
    items: list[SaleItemPublic]


class SaleSummary(SQLModel):
    id: int
    created_at: datetime
    customer_name: str
    payment_method: str
    total_cents: int


def create_app(database_url: str | None = None) -> FastAPI:
    if database_url is None:
        database_url = os.getenv("EKON_DATABASE_URL")
        if database_url is None:
            data_dir = Path(__file__).resolve().parent.parent / ".data"
            data_dir.mkdir(exist_ok=True)
            database_url = f"sqlite:///{(data_dir / 'ekon.db').as_posix()}"

    connect_args = {"check_same_thread": False} if database_url.startswith("sqlite:") else {}
    engine = create_engine(database_url, connect_args=connect_args)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        SQLModel.metadata.create_all(engine)
        with Session(engine) as session:
            if session.get(Business, 1) is None:
                session.add(Business(id=1, name="Empresa de demonstracao"))
                session.commit()
        yield
        engine.dispose()

    app = FastAPI(title="Ekon API local", lifespan=lifespan)

    @app.get("/", include_in_schema=False)
    def frontend():
        return FileResponse(ROOT / "index.html")

    @app.get("/styles.css", include_in_schema=False)
    def stylesheet():
        return FileResponse(ROOT / "styles.css", media_type="text/css")

    @app.get("/app.js", include_in_schema=False)
    def script():
        return FileResponse(ROOT / "app.js", media_type="application/javascript")

    app.mount("/assets", StaticFiles(directory=ROOT / "assets"), name="assets")

    def get_session():
        with Session(engine) as session:
            yield session

    SessionDep = Annotated[Session, Depends(get_session)]

    @app.get("/api/health")
    def health(session: SessionDep):
        session.exec(select(Business.id).limit(1)).first()
        return {"status": "ok"}

    @app.get("/api/products", response_model=list[ProductPublic])
    def list_products(session: SessionDep, q: str = "", limit: int = Query(default=50, ge=1, le=100)):
        statement = select(Product).where(Product.business_id == 1, Product.active)
        if q.strip():
            text = f"%{q.strip()}%"
            statement = statement.where((Product.name.ilike(text)) | (Product.code.ilike(text)))
        return session.exec(statement.order_by(Product.name).limit(limit)).all()

    @app.post("/api/products", response_model=ProductPublic, status_code=201)
    def create_product(payload: ProductCreate, session: SessionDep):
        duplicate = session.exec(select(Product).where(Product.business_id == 1, Product.code == payload.code)).first()
        if duplicate:
            raise HTTPException(status_code=409, detail="Codigo ja cadastrado")
        product = Product.model_validate(payload, update={"business_id": 1})
        session.add(product)
        try:
            session.commit()
        except IntegrityError:
            session.rollback()
            raise HTTPException(status_code=409, detail="Codigo ja cadastrado") from None
        session.refresh(product)
        return product

    @app.get("/api/products/{product_id}", response_model=ProductPublic)
    def read_product(product_id: int, session: SessionDep):
        product = session.get(Product, product_id)
        if product is None or product.business_id != 1 or not product.active:
            raise HTTPException(status_code=404, detail="Produto nao encontrado")
        return product

    @app.post("/api/sales", response_model=SalePublic, status_code=201)
    def create_sale(payload: SaleCreate, session: SessionDep):
        payload_hash = hashlib.sha256(payload.model_dump_json(exclude={"request_key"}).encode()).hexdigest()
        if payload.request_key:
            existing = session.exec(select(SaleSubmission).where(
                SaleSubmission.business_id == 1, SaleSubmission.request_key == payload.request_key
            )).first()
            if existing:
                if existing.payload_hash != payload_hash:
                    raise HTTPException(status_code=409, detail="Chave de envio reutilizada com outra venda")
                return session.get(Sale, existing.sale_id)

        ids = [line.product_id for line in payload.items]
        if len(ids) != len(set(ids)):
            raise HTTPException(status_code=422, detail="Produto repetido na venda")

        products = session.exec(select(Product).where(Product.business_id == 1, Product.id.in_(ids), Product.active)).all()
        by_id = {product.id: product for product in products}
        if len(by_id) != len(ids):
            raise HTTPException(status_code=422, detail="Produto inexistente ou inativo")

        subtotal = sum(by_id[line.product_id].price_cents * line.quantity for line in payload.items)
        if payload.discount_cents > subtotal:
            raise HTTPException(status_code=422, detail="Desconto maior que o subtotal")

        sale = Sale(
            business_id=1,
            customer_name=payload.customer_name,
            payment_method=payload.payment_method,
            subtotal_cents=subtotal,
            discount_cents=payload.discount_cents,
            total_cents=subtotal - payload.discount_cents,
        )
        sale.items = [
            SaleItem(
                product_id=line.product_id,
                product_name=by_id[line.product_id].name,
                quantity=line.quantity,
                unit_price_cents=by_id[line.product_id].price_cents,
                line_total_cents=by_id[line.product_id].price_cents * line.quantity,
            )
            for line in payload.items
        ]
        session.add(sale)
        session.flush()
        if payload.request_key:
            session.add(SaleSubmission(
                business_id=1, request_key=payload.request_key,
                payload_hash=payload_hash, sale_id=sale.id,
            ))
        try:
            session.commit()
        except IntegrityError:
            session.rollback()
            if not payload.request_key:
                raise
            existing = session.exec(select(SaleSubmission).where(
                SaleSubmission.business_id == 1, SaleSubmission.request_key == payload.request_key
            )).first()
            if existing and existing.payload_hash == payload_hash:
                return session.get(Sale, existing.sale_id)
            raise HTTPException(status_code=409, detail="Chave de envio reutilizada com outra venda") from None
        session.refresh(sale)
        return sale

    @app.get("/api/sales/{sale_id}", response_model=SalePublic)
    def read_sale(sale_id: int, session: SessionDep):
        sale = session.get(Sale, sale_id)
        if sale is None or sale.business_id != 1:
            raise HTTPException(status_code=404, detail="Venda nao encontrada")
        return sale

    @app.get("/api/sales", response_model=list[SaleSummary])
    def list_sales(session: SessionDep, limit: int = Query(default=50, ge=1, le=100)):
        statement = select(Sale).where(Sale.business_id == 1).order_by(Sale.id.desc()).limit(limit)
        return session.exec(statement).all()

    return app


app = create_app()
