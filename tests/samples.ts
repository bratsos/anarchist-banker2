export const card = [
  "Transaction date,Description,Merchant,Card number,Currency,Amount,Debit/Credit,Status",
  "30.04.2025,YOUR PAYMENT - THANK YOU,,**** 1212,CHF,-1000.00,Credit,Posted",
  '01.05.2025,"REVOLUT**9876*, ZURICH",Revolut,**** 1212,CHF,1000.00,Debit,Posted',
  "01.05.2025,Card refund,Shop,**** 1212,CHF,8.00,Credit,Posted",
  "02.05.2025,Pending,Market,**** 1212,CHF,9.00,Debit,Pending",
].join("\n");
export const wallet = [
  "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance",
  "Deposit,Current,2025-05-01 14:21:02,,Apple Pay deposit by *7777,1000,0,CHF,COMPLETED,1000",
  "Card Payment,Current,2025-05-02 12:34:56,,Market,-499,1,CHF,COMPLETED,500",
  "Card Payment,Current,2025-05-02 13:34:56,,Market,-500,0,CHF,COMPLETED,0",
  "Card Payment,Current,2025-05-02 14:34:56,,Market,-500,0,CHF,REVERTED,",
].join("\n");
export const bank = [
  "Date,Description,Account,Amount,Currency",
  "2025-04-29,Swisscard AECS GmbH,Checking,-1000,CHF",
  "2025-04-29,Coffee,Checking,-8,CHF",
].join("\n");
