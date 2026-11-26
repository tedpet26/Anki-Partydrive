using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using AsyncAwaitBestPractices;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using static OverdriveServer.NetStructures;

namespace OverdriveServer
{
    // WebSocket manager (ASP.NET Core / Kestrel edition).
    //
    // Originally built on Fleck 1.2.0; replaced because Fleck's frame layer is
    // broken on modern .NET: handshakes complete (clients "connect"), but
    // neither OnMessage nor outbound Notify delivers anything, and browser
    // connections die with "forcibly closed" (verified against the live
    // server on .NET 8). ASP.NET Core WebSockets on the already-referenced
    // Microsoft.AspNetCore.App shared framework handles the same role
    // reliably. Public API and wire protocol are unchanged.
    public class WebsocketManager
    {
        List<WebSocket> clients = new();
        readonly object clientsLock = new();
        readonly Dictionary<WebSocket, SemaphoreSlim> sendGates = new();
        static readonly JsonSerializerOptions jsOptions = new JsonSerializerOptions
        {
            WriteIndented = false,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            PropertyNameCaseInsensitive = true
        };
        WebApplication? app;

        public WebsocketManager() {
            var builder = WebApplication.CreateBuilder();
            builder.Logging.ClearProviders();
            builder.Logging.SetMinimumLevel(LogLevel.Error);
            app = builder.Build();
            app.Urls.Add("http://0.0.0.0:7118");
            app.UseWebSockets();
            app.Use((HttpContext context, Func<Task> next) => {
                if (context.WebSockets.IsWebSocketRequest) {
                    // Path-agnostic (like Fleck): any path upgrades, so existing
                    // clients (ws://host:7118, no path) keep working.
                    var ws = context.WebSockets.AcceptWebSocketAsync().Result;
                    var ip = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
                    HandleConnection(ws, ip);
                    return Task.CompletedTask;
                }
                context.Response.StatusCode = 400;
                return Task.CompletedTask;
            });
            _ = app.StartAsync(); // Kestrel binds in the background
            Console.WriteLine("WebSocket: ws://localhost:7118");
        }
        public void Cleanup(){
            lock (clientsLock) {
                foreach (var client in clients) { CloseQuietly(client); }
                clients.Clear();
                sendGates.Clear();
            }
            app?.StopAsync().Wait(TimeSpan.FromSeconds(3));
        }

        async void HandleConnection(WebSocket ws, string ip)
        {
            lock (clientsLock) { clients.Add(ws); }
            Console.WriteLine($"Client connected: {ip}, {clients.Count} clients connected");
            Program.CheckCurrentTrack(); //check if the track is valid
            await ReceiveLoop(ws, ip);
        }

        async Task ReceiveLoop(WebSocket ws, string ip)
        {
            var buffer = new byte[64 * 1024];
            try {
                while (ws.State == WebSocketState.Open) {
                    using var message = new MemoryStream();
                    WebSocketReceiveResult res;
                    do {
                        res = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                        if (res.MessageType == WebSocketMessageType.Close) {
                            await CloseQuietly(ws);
                            RemoveClient(ws, ip);
                            return;
                        }
                        message.Write(buffer, 0, res.Count);
                    } while (!res.EndOfMessage);
                    MessageToServerCallback(Encoding.UTF8.GetString(message.ToArray()));
                }
            }
            catch (Exception) { /* socket died - fall through to cleanup */ }
            RemoveClient(ws, ip);
        }

        void RemoveClient(WebSocket ws, string ip)
        {
            bool removed;
            lock (clientsLock) {
                removed = clients.Remove(ws);
                sendGates.Remove(ws, out _);
            }
            if (!removed) { return; }
            Console.WriteLine($"Client disconnected: {ip}, {clients.Count} clients connected");
            OnClientLost();
        }

        static async Task CloseQuietly(WebSocket ws)
        {
            try {
                if (ws.State == WebSocketState.Open) {
                    await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None);
                }
            } catch (Exception) { }
            try { ws.Dispose(); } catch (Exception) { }
        }

        public bool HasClients()
        { lock (clientsLock) { return clients.Count > 0; } }

        void SendMessageToClient(string message) {
            WebSocket[] snapshot;
            lock (clientsLock) { snapshot = clients.ToArray(); }
            foreach (var ws in snapshot) {
                // WebSocket allows only one outstanding send per connection -
                // serialize per client (upstream Fleck code raced here).
                SemaphoreSlim gate;
                lock (clientsLock) {
                    if (!sendGates.TryGetValue(ws, out gate!)) {
                        gate = new SemaphoreSlim(1, 1);
                        sendGates[ws] = gate;
                    }
                }
                _ = SendOne(ws, gate, message);
            }
        }

        static async Task SendOne(WebSocket ws, SemaphoreSlim gate, string message) {
            try {
                await gate.WaitAsync();
                try {
                    var bytes = Encoding.UTF8.GetBytes(message);
                    await ws.SendAsync(new ArraySegment<byte>(bytes),
                        WebSocketMessageType.Text, true, CancellationToken.None);
                } finally { gate.Release(); }
            }
            catch (Exception) { /* dead connection - its receive loop cleans up */ }
        }

        public void Notify(string eventType, object data) {
            if (!HasClients()) { return; }
            var webhookData = new WebhookData {
                EventType = eventType,
                Payload = data
            };
            try {
                string jsonString = JsonSerializer.Serialize(webhookData, jsOptions);
                SendMessageToClient(jsonString);
            }
            catch (Exception ex) {
                Console.WriteLine($"Error serializing message for event {eventType}: {ex.Message}");
            }
        }

        void MessageToServerCallback(string message) {
            // Handle the message from the client here
            try{
                // NOTE: must pass jsOptions here - the server broadcasts
                // camelCase ("eventType"), so case-sensitive deserialization
                // (the default) leaves EventType null and silently drops
                // EVERY inbound message (the public branch's whole API was
                // dead this way - garage/panel commands never ran).
                var webhookData = JsonSerializer.Deserialize<WebhookData>(message, jsOptions);
                if(webhookData == null) { return; }
                if(webhookData.EventType == SV_CAR_MOVE){

                    //data will be id:speed:offset
                    //offset or speed may be - meaning null
                    string[] data = ((JsonElement)webhookData.Payload).GetString().Split(":");
                    if(data.Length != 3) { return; }
                    string id = data[0];
                    Car car = Program.carSystem.GetCar(id);
                    if(car == null) { return; }
                    if(data[1] != "-") { car.SetCarSpeed(int.Parse(data[1]), 5000, false); }
                    if(data[2] != "-") { car.SetCarLane(float.Parse(data[2])); }
                }else if(webhookData.EventType == SV_REFRESH_CONFIGS){
                    Program.carSystem.UpdateConfigs();
                } else if(webhookData.EventType == SV_LINEUP){
                    Program.trackManager.RequestLineup();
                } else if(webhookData.EventType == SV_LINEUP_CANCEL){
                    Program.trackManager.CancelLineup();
                } else if(webhookData.EventType == SV_CAR_S_LIGHTS){ //simple lights
                    string[] data = ((JsonElement)webhookData.Payload).GetString().Split(":");
                    if(data.Length != 4) { return; }
                    string id = data[0];
                    Car car = Program.carSystem.GetCar(id);
                    if(car == null) { return; }
                    int R = int.Parse(data[1]);
                    int G = int.Parse(data[2]);
                    int B = int.Parse(data[3]);
                    car.SetEngineRGB(R, G, B);
                } else if(webhookData.EventType == SV_CAR_C_LIGHTS){
                    //deserialize the payload as new{carID = car.id, lights = lights}
                    var data = JsonSerializer.Deserialize<LightData[]>(((JsonElement)webhookData.Payload).GetProperty("lights").ToString());
                    string carid = ((JsonElement)webhookData.Payload).GetProperty("carID").GetString();
                    Car car = Program.carSystem.GetCar(carid);
                    if(car == null) { Program.Log($"Car {carid} not found"); return; }
                    if(data == null) { Program.Log($"Car {carid} lights data is null"); return; }
                    car.SetLights(data);
                } else if(webhookData.EventType == SV_GET_TRACK){ //send the track data to the client
                    Notify(EVENT_TR_DATA, Program.trackManager.TrackDataAsJson());
                } else if(webhookData.EventType == SV_GET_CARS){ //send the car data to the client
                    Notify(EVENT_CAR_DATA, Program.carSystem.CarDataAsJson());
                } else if(webhookData.EventType == SV_GET_AVAILABLE_CARS){ //send the available car data to the client
                    Notify(EVENT_AVAILABLE_CARS, Program.carSystem.AvailableCarDataAsJson());
                } else if(webhookData.EventType == SV_CONNECT_CAR){ //connect to a specific available car
                    string carId = ((JsonElement)webhookData.Payload).GetString();
                    if(carId != null){
                        Program.carSystem.ConnectToAvailableCar(carId);
                    }
                } else if(webhookData.EventType == SV_DISCONNECT_CAR){ //disconnect from a specific connected car
                    string carId = ((JsonElement)webhookData.Payload).GetString();
                    if(carId != null){
                        Program.carSystem.DisconnectCar(carId);
                    }
                } else if(webhookData.EventType == SV_TR_START_SCAN){
                    int finishLines = int.Parse(webhookData.Payload.ToString());
                    Program.trackScanner.ScanTrack(finishLines);
                } else if(webhookData.EventType == SV_TR_CANCEL_SCAN){
                    Program.trackScanner.CancelScan();
                } else if(webhookData.EventType == SV_CLIENT_CLOSED){
                    Program.clientClosedGracefully = true; //set the client closed flag to true
                } else if(webhookData.EventType == SV_CAR_UPDATE_MODEL){
                    string data = ((JsonElement)webhookData.Payload).GetString();
                    string[] parts = data.Split(":");
                    if(parts.Length != 2) { return; }
                    string carId = parts[0];
                    if(!uint.TryParse(parts[1], out uint newModel)) {
                        Program.Log($"Invalid model number: {parts[1]}");
                        return;
                    }
                    Car car = Program.carSystem.GetCar(carId);
                    if(car == null) {
                        Program.Log($"Car with ID {carId} not found");
                        return;
                    }
                    car.UpdateCarModel(newModel).SafeFireAndForget();
                    Program.Log($"Model update command initiated for car {carId} -> model {newModel}");
                }
            }
            catch (Exception ex) {
                Console.WriteLine($"Error deserializing message: {ex.Message}");
                return;
            }
        }

        void OnClientLost(){
            if(Program.requireClient && !HasClients()){
                //quit the program if the client disconnects
                SendLogAndQuit().SafeFireAndForget(); //send the log and quit
            }
        }
        async Task SendLogAndQuit(){
            if(!Program.clientClosedGracefully){
                int seconds = 10;
                for(int i = seconds; i > 0; i--){
                    Console.WriteLine($"Client disconnected unexpectedly || sending crash log in {i} seconds");
                    await Task.Delay(1000); //wait for 1 second
                }
                string localLowPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "..", "LocalLow");
                string path = Path.Combine(localLowPath, "ReplayStudios", "ReplayStudios Partydrive", "Player.log");
                if (File.Exists(path))
                {

                }
                else {
                    Console.WriteLine("Log file not found, quitting without sending log");
                    await Task.Delay(2000); //wait for 1 second
                }
            }else{
                Console.WriteLine("Client disconnected gracefully, quitting without sending log");
            }

            Environment.Exit(0); //exit the program
        }
    }
}
