# Ekon

Protótipo de caixa para pequenos comércios. A interface permite cadastrar e buscar produtos, montar uma venda, aplicar desconto, registrar a forma de pagamento e consultar o histórico. A API usa preços do catálogo, guarda os itens vendidos e trata reenvios da mesma venda com uma chave de idempotência.

HTML, CSS e JavaScript na interface. FastAPI e SQLModel no servidor. SQLite para demonstração e configuração opcional para PostgreSQL.

## Rodar localmente no Windows

No PowerShell, na raiz do projeto e com Python instalado:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Abra `http://127.0.0.1:8000/` para a interface ou `http://127.0.0.1:8000/docs` para a API. Use produtos e clientes fictícios para demonstrar uma venda. Sem `EKON_DATABASE_URL`, a aplicação cria um banco SQLite em `.data/`. Para PostgreSQL, defina essa variável só no ambiente de execução com sua própria conexão.

## Testar a API

```powershell
.\.venv\Scripts\python.exe -m unittest backend.test_main
```

O escopo atual é o de um caixa local por empresa. A forma de pagamento é registrada no sistema. O aplicativo ainda precisa de controles de acesso, separação de dados por loja e operação em produção para funcionar como um serviço hospedado. Veja o [plano para SaaS](ROADMAP-SAAS.md).
