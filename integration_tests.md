# Integration Tests

The following table outlines the integration test scenarios for the Multi-Vendor Service Marketplace, verifying the interaction between different system modules and the end-to-end user journey.

| Test Case ID | Integration Scenario | Description | Expected Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| IT-01 | Script-to-Booking Integration | Verify that the JSON structure saved by the vendor in the "Script Builder" (Algorithm 1) is correctly parsed and rendered as a chat interface for the customer during the "Booking Flow" (Algorithm 3). | Customer sees the correct chat interface based on the saved script. | Pass |
| IT-02 | Real-Time Queue Integration | Verify that when a customer completes a booking, the Operator's Dashboard updates instantly via Socket.IO without requiring a page refresh. | Operator's Dashboard shows the new booking immediately. | Pass |
| IT-03 | End-to-End User Journey | A complete user journey: user registers, searches for a "Plumber", books a service by answering script questions, and enters the queue. | SME owner receives the request; database records are created; notifications are delivered. | Pass |
