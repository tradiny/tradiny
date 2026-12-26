![Architecture](../images/architecture.drawio.png)

The architecture is divided into two main components: **Frontend** and **Backend**.

### Frontend

- **TradinyChart**: Manages various components: Axis, Data, Render, Cache, DOM, Save, TickFormatter, SegmentTree, Drawing, Grid, Utils, Image, Interaction, Operations.

- **Templates**: Manages layout structure.

- **Picker**: Allows users to pick color, grid, draw tools.

- **Data Provider**: Connects with the backend service to fetch data.

- **WebSocket**: Facilitates communication with the backend.

- **External Libraries**:

    - **D3**: Used for data visualization.
    - **D3FC**: Enhances D3 with financial charting.
    - **blueimp-tmpl**: Used for templating.

- **Language**: The frontend is written in strict TypeScript; all sources are `.ts` modules and the code is enforced at zero type diagnostics (see the Type Safety and Tests page under Frontend).

### Backend

- **FastAPI WebSocket**: Handles data flow and communication with the frontend.
- **SQLite**: Stores and manages data locally.
- **Data Provider**: Interfaces with external data services (e.g., BinanceProvider, HyperliquidProvider, PolygonProvider). Each provider runs in its own process with a single asyncio event loop; the backend code is strictly typed and enforced by `ty` and automated test gates (see the Type Safety and Tests page under Backend).
- **Indicators**: Process data and provide analytical insights.
    - **pandas_ta**: Performs technical analysis computations.
- **Alerts**: Sends notifications. Note, it connects to the WebSocket as a client to retrieve data for alert evaluation.
