import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { FILES_ROOT, initSchema, queryAll, queryGet, runSql, withTransaction, closeDb } = await import(
  '../server/db.mjs'
);

await initSchema();

const CHUNK_SIZE_BYTES = 512 * 1024;
const RESOURCE_FOLDERS = [
  'Imp Resources',
  'Syllabus',
  'Notes',
  'Question Banks',
  'Previous Year Question Papers',
  'Current Question Papers',
];

const SYLLABUS_DATA = {
  ML: {
    fileName: 'SPPU_TE_Comp_2024_ML_Syllabus.html',
    courseCode: 'PCC-351-COM',
    title: 'Machine Learning',
    category: 'Program Core Course (PCC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '3 Credits',
    teachingScheme: 'Theory: 3 Hrs/Week (45 Hrs)',
    examScheme: 'CCE: 30 Marks · ESE: 70 Marks · Total: 100 Marks',
    objectives: [
      'Understand core machine learning paradigms, geometric/probabilistic models, and feature engineering.',
      'Apply supervised regression and classification algorithms with regularization and evaluation metrics.',
      'Implement unsupervised clustering, ensemble methods, and reinforcement learning fundamentals.',
    ],
    outcomes: [
      'CO1: Explain machine learning fundamentals, feature transformations, and dimensionality reduction.',
      'CO2: Formulate and evaluate regression models with Ridge/Lasso regularization.',
      'CO3: Build binary and multiclass classifiers and assess performance with confusion matrix metrics.',
      'CO4: Apply clustering (K-Means, Hierarchical, DBSCAN) and ensemble learning techniques.',
      'CO5: Model sequential decision problems using Markov Decision Processes and Reinforcement Learning.',
    ],
    units: [
      {
        unit: 'Unit I',
        title: 'Fundamentals of Machine Learning',
        hours: '9 Hours',
        topics: [
          'Scope of Machine Learning; AI vs. ML vs. Data Science; Traditional Programming vs. ML paradigm; Real-world engineering applications.',
          'Types of Learning: Supervised, Unsupervised, Semi-supervised, and Reinforcement Learning.',
          'Models of ML: Geometric models, Probabilistic models, Logical models, Grouping and Grading models, Parametric and Non-parametric models.',
          'Feature Engineering: Feature selection, feature extraction, and feature transformation.',
          'Dimensionality Reduction: Principal Component Analysis (PCA) and Linear Discriminant Analysis (LDA).',
        ],
      },
      {
        unit: 'Unit II',
        title: 'Supervised Learning – Regression',
        hours: '9 Hours',
        topics: [
          'Need for regression; Regression vs. Correlation; Univariate vs. Multivariate; Linear vs. Nonlinear; Simple vs. Multiple.',
          'Bias–Variance Tradeoff, Overfitting, and Underfitting.',
          'Regression Algorithms: Simple & Multiple Linear Regression, Polynomial Regression, Decision Tree Regression, Random Forest Regression, Support Vector Regression (SVR).',
          'Regularization Techniques: Ridge Regression (L2) and Lasso Regression (L1).',
          'Evaluation Metrics: MSE, MAE, RMSE, and R-squared (R²).',
        ],
      },
      {
        unit: 'Unit III',
        title: 'Supervised Learning – Classification',
        hours: '9 Hours',
        topics: [
          'Need for classification; Binary vs. Multiclass classification; Balanced and Imbalanced classification problems.',
          'Binary Classification: Logistic Regression, Linear classification models, Decision Boundaries, Support Vector Machines (SVM), Naive Bayes, KNN, Decision Trees.',
          'Performance Evaluation: Confusion Matrix, Accuracy, Precision, Recall, F1-Score, ROC-AUC.',
          'Multiclass Classification: One-vs-One (OvO) and One-vs-All (OvA) strategies, and multiclass confusion matrices.',
        ],
      },
      {
        unit: 'Unit IV',
        title: 'Unsupervised Learning and Ensemble Learning',
        hours: '9 Hours',
        topics: [
          'Introduction to Clustering: Partitional Clustering (K-Means, K-Medoids), Hierarchical Clustering, Density-based Clustering (DBSCAN).',
          'Ensemble Learning: Voting Classifiers, Bagging (Random Forest), Boosting (AdaBoost, Gradient Boosting), and Stacking.',
          'Case Studies: Customer Segmentation and Sales Prediction.',
        ],
      },
      {
        unit: 'Unit V',
        title: 'Reinforcement Learning',
        hours: '9 Hours',
        topics: [
          'Need for Reinforcement Learning; Components of RL (Agent, Environment, State, Action, Reward); Comparison with Supervised & Unsupervised Learning; Applications and Challenges.',
          'Markov Decision Process (MDP): Markov property, elements of MDP, episodic and continuing tasks.',
          'RL Framework: Policy, State Value Function, Action Value Function, and the Bellman Equation; Q-Learning basics.',
        ],
      },
    ],
    books: [
      'Peter Flach, "Machine Learning: The Art and Science of Algorithms that Make Sense of Data", Cambridge University Press.',
      'Tom Mitchell, "Machine Learning", McGraw Hill.',
      'Aurélien Géron, "Hands-On Machine Learning with Scikit-Learn, Keras, and TensorFlow", O’Reilly Media.',
      'Ethem Alpaydin, "Introduction to Machine Learning", MIT Press.',
    ],
  },

  MLL: {
    fileName: 'SPPU_TE_Comp_2024_MLL_Syllabus.html',
    courseCode: 'PCC-353-COM',
    title: 'Machine Learning Lab',
    category: 'Program Core Course Lab (PCC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '2 Credits',
    teachingScheme: 'Practical: 4 Hrs/Week',
    examScheme: 'Term Work (TW): 25 Marks · Practical (PR): 50 Marks · Total: 75 Marks',
    objectives: [
      'Implement end-to-end data preprocessing, feature scaling, and dimensionality reduction pipelines in Python.',
      'Build, regularize, and benchmark regression, classification, clustering, and ensemble ML models on open-access datasets.',
    ],
    outcomes: [
      'CO1: Perform EDA, handle missing/categorical features, and apply PCA/LDA.',
      'CO2: Implement and evaluate Linear, Polynomial, Ridge, and Lasso regression models.',
      'CO3: Train and evaluate binary/multiclass classifiers using Confusion Matrix and F1-Score.',
      'CO4: Apply K-Means, DBSCAN, and Ensemble techniques (Bagging/Boosting) and build a complete ML mini-project.',
    ],
    practicals: [
      {
        title: 'Lab 1: Data Preprocessing & Exploratory Data Analysis (EDA)',
        detail: 'Clean a real-world dataset: handle missing values, encode categorical variables, treat outliers, and scale features.',
      },
      {
        title: 'Lab 2: Dimensionality Reduction (PCA & LDA)',
        detail: 'Implement Principal Component Analysis (PCA) and Linear Discriminant Analysis (LDA) on a high-dimensional open-access dataset to study variance retention.',
      },
      {
        title: 'Lab 3: Multiple Linear Regression',
        detail: 'Implement Multiple Linear Regression on a predictive dataset (e.g., housing/ride prices) and evaluate using MSE, MAE, RMSE, and R².',
      },
      {
        title: 'Lab 4: Polynomial Regression & Regularization (Ridge / Lasso)',
        detail: 'Demonstrate overfitting/underfitting with Polynomial Regression and apply L2 (Ridge) and L1 (Lasso) regularization.',
      },
      {
        title: 'Lab 5: Logistic Regression Classification',
        detail: 'Implement Logistic Regression for binary/multiclass classification and evaluate using Confusion Matrix, Precision, Recall, and F1-Score.',
      },
      {
        title: 'Lab 6: Support Vector Machine (SVM) Classifier',
        detail: 'Train SVM models with linear, polynomial, and RBF kernels and analyze decision boundaries and accuracy.',
      },
      {
        title: 'Lab 7: Unsupervised Clustering (K-Means & DBSCAN)',
        detail: 'Implement K-Means (with Elbow method) and DBSCAN clustering on an unlabeled dataset and compare cluster cohesion.',
      },
      {
        title: 'Lab 8: Ensemble Learning (Random Forest / Boosting)',
        detail: 'Implement Voting, Bagging (Random Forest), and Boosting (AdaBoost / Gradient Boosting) classifiers and compare generalization.',
      },
      {
        title: 'Lab 9: Reinforcement Learning Simulation',
        detail: 'Implement a basic MDP / Q-Learning environment simulation demonstrating policy updates and reward convergence.',
      },
      {
        title: 'Lab 10: Comprehensive ML Mini-Project',
        detail: 'End-to-end ML pipeline from data acquisition and feature engineering to model evaluation and presentation.',
      },
    ],
    books: [
      'Aurélien Géron, "Hands-On Machine Learning with Scikit-Learn, Keras, and TensorFlow", O’Reilly Media.',
      'Sebastian Raschka, "Python Machine Learning", Packt Publishing.',
    ],
  },

  SEM: {
    fileName: 'SPPU_TE_Comp_2024_SEM_Syllabus.html',
    courseCode: 'PCC-352-COM',
    title: 'Software Engineering and Modelling',
    category: 'Program Core Course (PCC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '2 / 3 Credits',
    teachingScheme: 'Theory: 30 Hours',
    examScheme: 'CCE: 30 Marks · ESE: 70 Marks · Total: 100 Marks',
    objectives: [
      'Understand software process frameworks, SDLC models, and Agile development practices.',
      'Master requirements engineering, SRS preparation, and structural/behavioral UML software modelling.',
      'Apply software project estimation, risk management, testing strategies, quality assurance, and modern DevOps practices.',
    ],
    outcomes: [
      'CO1: Select and justify appropriate software process models for real-world engineering projects.',
      'CO2: Elicit, analyze, and document functional and non-functional requirements in an IEEE SRS.',
      'CO3: Design structural and behavioral system models using standard UML diagrams.',
      'CO4: Perform project estimation, risk planning (RMMM), and apply white-box/black-box testing.',
      'CO5: Explain SQA standards, DevOps CI/CD pipelines, and AI-assisted software engineering trends.',
    ],
    units: [
      {
        unit: 'Unit I',
        title: 'Introduction to Software Engineering',
        hours: '6 Hours',
        topics: [
          'Software Engineering Fundamentals: Definition, Importance, Software Crisis, Software Myths & Reality.',
          'The Software Process: Software Process Framework, Software Development Life Cycle (SDLC).',
          'Prescriptive Process Models: Waterfall Model, V-Model, Incremental Process Models.',
          'Evolutionary Process Models: Prototyping, Spiral Model, Rapid Application Development (RAD).',
          'Agile Development Models: Agility and Cost of Change, Extreme Programming (XP), Scrum, and Kanban.',
        ],
      },
      {
        unit: 'Unit II',
        title: 'Requirements Engineering',
        hours: '6 Hours',
        topics: [
          'Establishing the Groundwork: Identifying Stakeholders, Recognizing Multiple Viewpoints, Collaboration.',
          'Requirement Types: Functional vs. Non-functional Requirements, Requirement Traceability.',
          'Eliciting & Validating Requirements: Collaborative Gathering, Interviews/JAD, Negotiation, Validation.',
          'Software Requirements Specification (SRS): IEEE SRS structure and modelling.',
        ],
      },
      {
        unit: 'Unit III',
        title: 'Software Modelling (UML)',
        hours: '6 Hours',
        topics: [
          'Introduction to Software Modelling: Objectives, Principles, and Advantages of Modelling.',
          'Unified Modelling Language (UML): Structural and Behavioral Building Blocks, 4+1 Architectural View.',
          'Structural Modelling: Class Diagrams, Object Diagrams, Package, Component, and Deployment Diagrams.',
          'Behavioral Modelling: Use Case Diagrams, Sequence Diagrams, Collaboration Diagrams, Activity Diagrams, and State Machine Diagrams.',
        ],
      },
      {
        unit: 'Unit IV',
        title: 'Software Project Management and Testing',
        hours: '6 Hours',
        topics: [
          'Software Project Management: The 4 P’s (People, Product, Process, Project), WBS, Empirical/COCOMO & FP Estimation.',
          'Risk Management: Risk Identification, Risk Projection, RMMM Plan.',
          'Testing Fundamentals: Strategic Approach, Test-Driven Development (TDD), Debugging.',
          'Testing Techniques: White-Box Testing (Basis Path, Control Structure) and Black-Box Testing (Equivalence Partitioning, Boundary Value Analysis).',
          'Levels of Testing: Unit, Integration, Validation, System, and Acceptance Testing.',
        ],
      },
      {
        unit: 'Unit V',
        title: 'Advanced Concepts in Software Engineering',
        hours: '6 Hours',
        topics: [
          'Quality Management: Software Quality Assurance (SQA), Quality Factors, ISO 9000 Standards, CMMI.',
          'DevOps & CI/CD: Continuous Integration, Continuous Delivery, DevSecOps pipelines.',
          'Modern Architectures & Trends: Component-Based SE (CBSE), SOA, Event-Driven & Serverless patterns.',
          'Emerging Paradigms: AI-assisted software development, automated testing, low-code/no-code, and software sustainability.',
        ],
      },
    ],
    books: [
      'Roger S. Pressman & Bruce R. Maxim, "Software Engineering: A Practitioner’s Approach", McGraw Hill.',
      'Ian Sommerville, "Software Engineering", Pearson Education.',
      'Grady Booch, James Rumbaugh, Ivar Jacobson, "The Unified Modeling Language User Guide", Addison-Wesley.',
    ],
  },

  SEML: {
    fileName: 'SPPU_TE_Comp_2024_SEML_Syllabus.html',
    courseCode: 'PCC-354-COM',
    title: 'Software Engineering and Modelling Lab',
    category: 'Program Core Course Lab (PCC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '1 Credit',
    teachingScheme: 'Practical: 2 Hrs/Week',
    examScheme: 'Term Work (TW): 25 Marks · Oral (OR): 25 Marks · Total: 50 Marks',
    objectives: [
      'Apply SDLC models and IEEE SRS documentation practices to a realistic software case study.',
      'Construct complete structural, behavioral, and architectural UML diagrams using CASE tools.',
      'Execute software effort estimation, project scheduling, and systematic test case design.',
    ],
    outcomes: [
      'CO1: Prepare a project charter, justify SDLC selection, and draft an IEEE-compliant SRS.',
      'CO2: Design Use Case, Class, Object, Sequence, Activity, Statechart, Component, and Deployment diagrams.',
      'CO3: Compute FP/COCOMO estimates and design Black-Box/White-Box test cases.',
    ],
    practicals: [
      {
        title: 'Assignment 1: Project Charter & SDLC Process Selection',
        detail: 'Define problem statement, stakeholders, scope, constraints, and justify an SDLC model (Agile/Scrum/Spiral/V-Model).',
      },
      {
        title: 'Assignment 2: Requirements Engineering & IEEE SRS',
        detail: 'Elicit functional and non-functional requirements and draft a formal IEEE Software Requirements Specification document.',
      },
      {
        title: 'Assignment 3: UML Use Case Diagram & Scenarios',
        detail: 'Identify actors, use cases, include/extend/generalization relationships, and write detailed use case narratives.',
      },
      {
        title: 'Assignment 4: Structural UML (Class & Object Diagrams)',
        detail: 'Model domain classes, attributes, operations, multiplicities, aggregation/composition, and object instances.',
      },
      {
        title: 'Assignment 5: Behavioral UML (Sequence & Collaboration Diagrams)',
        detail: 'Model dynamic message passing and object lifelines for core system workflows.',
      },
      {
        title: 'Assignment 6: Behavioral UML (Activity & State Chart Diagrams)',
        detail: 'Create swimlane activity workflows and state transition diagrams for critical domain entities.',
      },
      {
        title: 'Assignment 7: Architectural UML (Component & Deployment Diagrams)',
        detail: 'Design software component interfaces and physical node/server deployment topology.',
      },
      {
        title: 'Assignment 8: Effort Estimation & Project Scheduling',
        detail: 'Compute Function Points / COCOMO estimates and build a WBS & Gantt chart.',
      },
      {
        title: 'Assignment 9: Software Testing & Test Case Design',
        detail: 'Design and execute black-box (BVA/Equivalence) and white-box test cases with a defect report.',
      },
    ],
    books: [
      'Roger S. Pressman, "Software Engineering: A Practitioner’s Approach", McGraw Hill.',
      'Hassan Gomaa, "Software Modeling and Design: UML, Use Cases, Patterns, and Software Architectures", Cambridge University Press.',
    ],
  },

  DS: {
    fileName: 'SPPU_TE_Comp_2024_DS_Syllabus.html',
    courseCode: 'PEC-361B-COM',
    title: 'Distributed Systems',
    category: 'Program Elective Course II (PEC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '3 Credits',
    teachingScheme: 'Theory: 3 Hrs/Week',
    examScheme: 'CCE: 30 Marks · ESE: 70 Marks · Total: 100 Marks',
    objectives: [
      'Understand distributed system characteristics, design goals, architectural styles, and middleware.',
      'Analyze communication mechanisms, clock synchronization, mutual exclusion, and election algorithms.',
      'Study consistency models, replication, distributed file systems, consensus, and cloud-native distributed frameworks.',
    ],
    outcomes: [
      'CO1: Explain architectural styles, transparency goals, and middleware organization in distributed systems.',
      'CO2: Apply RPC, message/stream communication, logical clocks (Lamport/Vector), and mutual exclusion.',
      'CO3: Compare election protocols, consistency models, and replica management schemes.',
      'CO4: Describe Distributed File Systems (NFS/HDFS) and distributed naming services.',
      'CO5: Evaluate P2P overlays, CAP theorem, Paxos/Raft consensus, and modern cloud/edge architectures.',
    ],
    units: [
      {
        unit: 'Unit I',
        title: 'Introduction to Distributed Systems & Architecture',
        hours: '9 Hours',
        topics: [
          'Definition, characteristics, and design goals: resource sharing, distribution transparency, openness, scalability.',
          'Types of distributed systems and architectural styles: Layered, Object-based, Event-based / Publish-Subscribe.',
          'Middleware organization (wrappers, interceptors) and system architectures (centralized, decentralized, hybrid).',
        ],
      },
      {
        unit: 'Unit II',
        title: 'Communication and Synchronization',
        hours: '9 Hours',
        topics: [
          'Layered protocols, Remote Procedure Calls (RPC), Message-Oriented Communication (MOM), Stream-Oriented Communication.',
          'Physical Clock Synchronization: Cristian’s algorithm, Berkeley algorithm, Network Time Protocol (NTP).',
          'Logical Clocks: Lamport’s logical clocks and Vector clocks.',
          'Distributed Mutual Exclusion algorithms (Centralized, Ricart-Agrawala, Token Ring).',
        ],
      },
      {
        unit: 'Unit III',
        title: 'Coordination, Consistency, and Replication',
        hours: '9 Hours',
        topics: [
          'Distributed Election Algorithms: Bully algorithm and Ring algorithm.',
          'Consistency Models: Data-centric consistency (Strict, Sequential, Causal, Eventual) and Client-centric consistency.',
          'Replica Management, Epidemic algorithms, and Fault Tolerance fundamentals.',
        ],
      },
      {
        unit: 'Unit IV',
        title: 'Distributed File Systems and Naming',
        hours: '9 Hours',
        topics: [
          'Distributed File System (DFS) architecture, file models, access methods, sharing semantics, caching schemes, replication.',
          'Case Studies: Network File System (NFS) and Hadoop Distributed File System (HDFS) overview.',
          'Naming Services: Flat naming, Structured naming, and Attribute-based naming.',
        ],
      },
      {
        unit: 'Unit V',
        title: 'Advancements in Distributed Systems',
        hours: '9 Hours',
        topics: [
          'Peer-to-Peer (P2P) systems, unstructured overlays (Napster/Gnutella), Distributed Hash Tables (Chord, Pastry).',
          'FLP Impossibility, CAP Theorem, Consensus algorithms (Paxos, Raft), Byzantine Generals problem.',
          'Cloud-native & Edge distributed systems, Container orchestration (Docker/Kubernetes), Blockchain & Amazon Dynamo.',
        ],
      },
    ],
    books: [
      'Maarten van Steen & Andrew S. Tanenbaum, "Distributed Systems: Principles and Paradigms", 3rd Edition.',
      'George Coulouris, Jean Dollimore, Tim Kindberg, "Distributed Systems: Concepts and Design", 5th Edition, Pearson.',
      'Ajay D. Kshemkalyani & Mukesh Singhal, "Distributed Computing: Principles, Algorithms and Systems", Cambridge University Press.',
      'Mukesh Singhal & Niranjan G. Shivaratri, "Advanced Concepts in Operating Systems", McGraw Hill.',
    ],
  },

  DVA: {
    fileName: 'SPPU_TE_Comp_2024_DVA_Syllabus.html',
    courseCode: 'PEC-362B-COM',
    title: 'Data Visualization and Analytics',
    category: 'Program Elective Course III (PEC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '3 Credits',
    teachingScheme: 'Theory: 3 Hrs/Week (45 Hrs)',
    examScheme: 'CCE: 30 Marks · ESE: 70 Marks · Total: 100 Marks',
    objectives: [
      'Understand the Data Analytics Lifecycle, Big Data characteristics, and data wrangling workflows.',
      'Apply inferential statistics, predictive analytics, and text analytics using Python.',
      'Design clear, interactive visualizations and understand big data processing architectures.',
    ],
    outcomes: [
      'CO1: Explain data wrangling methods and the 6 phases of the Data Analytics Lifecycle.',
      'CO2: Compute descriptive/inferential statistics and execute hypothesis tests (Chi-Square, t-test, correlation).',
      'CO3: Implement predictive models (Linear/Logistic Regression, Apriori) using NumPy and Pandas.',
      'CO4: Perform text preprocessing (TF-IDF) and evaluate classifiers using Precision, Recall, F1, and ROC-AUC.',
      'CO5: Build effective visual dashboards and explain Hadoop/MapReduce/Spark processing basics.',
    ],
    units: [
      {
        unit: 'Unit I',
        title: 'Introduction to Data Analytics and Life Cycle',
        hours: '9 Hours',
        topics: [
          'Introduction to Data Science & Big Data (5 V’s); Business Intelligence vs. Data Science; Applications.',
          'Data types and collection methods; Data Wrangling: Data Cleaning, Integration, Reduction, Transformation, Discretization.',
          'Data Analytics Lifecycle (6 Phases): Discovery, Data Preparation, Model Planning, Model Building, Communicating Results, Operationalization.',
        ],
      },
      {
        unit: 'Unit II',
        title: 'Inferential Statistics',
        hours: '9 Hours',
        topics: [
          'Measures of Central Tendency (Mean, Median, Mode, Mid-range) and Dispersion (Range, Variance, Mean Deviation, Standard Deviation).',
          'Probability fundamentals and Bayes’ Theorem.',
          'Hypothesis Testing: Need and steps, Sample Hypothesis Testing, Pearson Correlation, Chi-Square Test, and t-test.',
        ],
      },
      {
        unit: 'Unit III',
        title: 'Predictive Analytics',
        hours: '9 Hours',
        topics: [
          'Python for Analytics: NumPy, Pandas, data manipulation and transformation.',
          'Data Preprocessing in Python: Removing duplicates, function/mapping transforms, replacing values, handling missing data.',
          'Analytics Taxonomy: Descriptive, Predictive, and Prescriptive analytics.',
          'Pattern & Regression Modeling: Association Rule Mining (Apriori Algorithm), Linear Regression, Logistic Regression.',
        ],
      },
      {
        unit: 'Unit IV',
        title: 'Text Analytics and Model Evaluation',
        hours: '9 Hours',
        topics: [
          'Text Preprocessing & NLP Basics: Tokenization, Stop-word removal, Stemming, Lemmatization, Bag of Words, TF-IDF.',
          'Text Classification & Clustering: Naive Bayes, Decision Trees, K-Means Clustering.',
          'Model Evaluation & Validation: Confusion Matrix, Accuracy, Precision, Recall, F1-Score, ROC-AUC, Cross-Validation, Overfitting/Underfitting.',
        ],
      },
      {
        unit: 'Unit V',
        title: 'Data Visualization and Big Data Processing',
        hours: '9 Hours',
        topics: [
          'Principles of Data Visualization: Visual perception, encoding choices, spotting trends, outliers, and anomalies.',
          'Charts & Dashboards: Bar, Line, Pie, Histogram, Scatter, Boxplot, Heatmaps; Tools (Matplotlib, Seaborn, Tableau / Power BI).',
          'Big Data Processing Frameworks: Hadoop Ecosystem overview, HDFS architecture, MapReduce paradigm, Apache Spark basics.',
        ],
      },
    ],
    books: [
      'Wes McKinney, "Python for Data Analysis: Data Wrangling with Pandas, NumPy, and Jupyter", O’Reilly Media.',
      'Raj Kamal & Preeti Saxena, "Big Data Analytics", McGraw Hill Education.',
      'Gareth James, Daniela Witten, Trevor Hastie, Robert Tibshirani, "An Introduction to Statistical Learning", Springer.',
      'Tom White, "Hadoop: The Definitive Guide" / Bill Chambers & Matei Zaharia, "Spark: The Definitive Guide", O’Reilly.',
    ],
  },

  EL: {
    fileName: 'SPPU_TE_Comp_2024_EL_DVA_Lab_Syllabus.html',
    courseCode: 'PEC-363-COM',
    title: 'Elective III Lab: Data Visualization and Analytics',
    category: 'Program Elective III Laboratory (PEC)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '2 Credits',
    teachingScheme: 'Practical: 4 Hrs/Week',
    examScheme: 'Term Work (TW): 25 Marks · Practical/Oral (PR/OR): 50 Marks · Total: 75 Marks',
    objectives: [
      'Gain hands-on proficiency in Python data wrangling with Pandas and NumPy.',
      'Perform statistical hypothesis testing, predictive/text modeling, and visual dashboard creation.',
    ],
    outcomes: [
      'CO1: Clean, transform, and summarize raw real-world datasets programmatically.',
      'CO2: Execute statistical correlation and hypothesis tests in Python.',
      'CO3: Implement predictive models, Apriori association rules, and evaluate text/classification pipelines.',
      'CO4: Design multi-chart analytical notebooks and interactive BI dashboards (Tableau / Power BI).',
    ],
    practicals: [
      {
        title: 'Lab 1: Data Wrangling & Preprocessing with Pandas / NumPy',
        detail: 'Load raw CSV/Excel datasets, handle missing/null values, remove duplicates, normalize features, and apply transformations.',
      },
      {
        title: 'Lab 2: Exploratory Data Analysis & Statistical Hypothesis Testing',
        detail: 'Compute mean, variance, standard deviation, Pearson correlation, Chi-Square test, and t-tests using SciPy / Statsmodels.',
      },
      {
        title: 'Lab 3: Predictive Modeling & Association Rules',
        detail: 'Implement Linear/Logistic Regression with Scikit-Learn and mine frequent itemsets using the Apriori algorithm.',
      },
      {
        title: 'Lab 4: Text Analytics & Classification Evaluation',
        detail: 'Preprocess text (tokenization, TF-IDF), train a Naive Bayes/Decision Tree classifier, and evaluate via Confusion Matrix, Precision, Recall, F1-Score.',
      },
      {
        title: 'Lab 5: Statistical Charts & Interactive Dashboard Design',
        detail: 'Build histograms, box plots, scatter plots, and heatmaps in Matplotlib/Seaborn, and design an interactive Tableau or Power BI dashboard.',
      },
    ],
    books: [
      'Wes McKinney, "Python for Data Analysis", O’Reilly Media.',
      'Jake VanderPlas, "Python Data Science Handbook", O’Reilly Media.',
    ],
  },

  GC: {
    fileName: 'SPPU_TE_Comp_2024_GC_Syllabus.html',
    courseCode: 'MDM-371-COM',
    title: 'Green Computing',
    category: 'Multidisciplinary Minor (MDM)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '2 Credits',
    teachingScheme: 'Theory / Guided Study: 2 Hrs/Week',
    examScheme: 'Term Work (TW): 25 Marks · Oral (OR): 25 Marks · Total: 50 Marks',
    objectives: [
      'Understand the environmental impact of IT infrastructure, carbon footprint, and e-waste hazards.',
      'Explore green hardware/software assets, virtualization, and energy-efficient data center design.',
      'Examine green IT compliance standards, policies, and AI-driven energy optimization.',
    ],
    outcomes: [
      'CO1: Explain the need for Green Computing, IT environmental footprint, and holistic green IT strategies.',
      'CO2: Design green business process models, enterprise architectures, and virtualized green assets.',
      'CO3: Evaluate data center Power Usage Effectiveness (PUE), cooling, and energy-efficient networking.',
      'CO4: Analyze environmental compliance standards (ENERGY STAR, EPEAT) and enterprise case studies.',
      'CO5: Describe AI/ML applications in smart grids, data center cooling, and sustainable HPC.',
    ],
    units: [
      {
        unit: 'Unit I',
        title: 'Fundamentals of Green Computing',
        hours: '6 Hours',
        topics: [
          'Definition, objectives, and necessity of Green Computing; Business, IT, and environment relationship.',
          'Environmental impact of IT infrastructure, carbon footprint metrics, electronic waste (E-waste) hazards.',
          'Holistic green IT strategies, green procurement, and sustainable hardware/software lifecycles.',
        ],
      },
      {
        unit: 'Unit II',
        title: 'Green Assets and Modelling',
        hours: '6 Hours',
        topics: [
          'Green assets: buildings, data centers, networks, processors, and peripheral devices.',
          'Green Business Process Management (BPM): modeling, optimization, and collaboration.',
          'Green Enterprise Architecture, environmental intelligence, server virtualization, and Green Information Systems.',
        ],
      },
      {
        unit: 'Unit III',
        title: 'Data Centres and Networking',
        hours: '6 Hours',
        topics: [
          'Data center sustainability, cooling technologies, and Power Usage Effectiveness (PUE) metrics.',
          'Server and storage virtualization to reduce server sprawl and idle energy draw.',
          'Energy-efficient networking protocols, routing strategies, and communication technologies.',
        ],
      },
      {
        unit: 'Unit IV',
        title: 'Compliance, Policies, and Case Studies',
        hours: '6 Hours',
        topics: [
          'Environmental legislation and international standards (ENERGY STAR, EPEAT, RoHS, ISO 14001).',
          'Corporate IT power-management policies, green metrics, and environmental auditing.',
          'Real-world case studies on sustainable enterprise IT and hyperscale green data centers.',
        ],
      },
      {
        unit: 'Unit V',
        title: 'AI in Green IT',
        hours: '6 Hours',
        topics: [
          'Role of AI and Machine Learning in optimizing IT energy utilization.',
          'Smart grids, AI-driven data center cooling optimization, and workload shifting.',
          'High-Performance Computing (HPC) power optimization and energy-aware cloud cluster deployment.',
        ],
      },
    ],
    books: [
      'San Murugesan & G. R. Gangadharan, "Harnessing Green IT: Principles and Practices", Wiley / IEEE.',
      'Bhuvan Unhelkar, "Green IT Strategies and Applications: Using Environmental Intelligence", CRC Press.',
    ],
  },

  GCL: {
    fileName: 'SPPU_TE_Comp_2024_GCL_Syllabus.html',
    courseCode: 'MDM-372-COM',
    title: 'Green Computing Lab',
    category: 'Multidisciplinary Minor Lab (MDM)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '1–2 Credits',
    teachingScheme: 'Practical: 2 Hrs/Week',
    examScheme: 'Term Work (TW): 50 Marks · Total: 50 Marks',
    objectives: [
      'Measure and audit energy usage, carbon footprint, and power efficiency of computing workloads.',
      'Apply virtualization, power-profile tuning, and green software optimization techniques.',
    ],
    outcomes: [
      'CO1: Profile system/application power consumption and calculate PUE and carbon metrics.',
      'CO2: Configure power management policies and server consolidation via containers/VMs.',
      'CO3: Refactor energy-heavy code/queries and document a Green IT case study.',
    ],
    practicals: [
      {
        title: 'Lab 1: System Power Profiling & Carbon Footprint Audit',
        detail: 'Measure CPU/GPU/memory power draw across idle and loaded workloads and estimate annual carbon emissions.',
      },
      {
        title: 'Lab 2: OS & Hardware Power Management Policies',
        detail: 'Configure dynamic voltage/frequency scaling (DVFS), sleep states, and automated power profiles for workstation fleets.',
      },
      {
        title: 'Lab 3: Server Consolidation via Virtualization / Containers',
        detail: 'Compare resource utilization and power overhead of consolidating multiple services using lightweight containers vs. separate VMs.',
      },
      {
        title: 'Lab 4: Data Center PUE & Cooling Efficiency Simulation',
        detail: 'Compute Power Usage Effectiveness (PUE) and Data Center Infrastructure Efficiency (DCiE) under varying IT and cooling loads.',
      },
      {
        title: 'Lab 5: Energy-Efficient Software & Query Optimization',
        detail: 'Benchmark and refactor resource-heavy loops, unindexed database queries, and redundant network calls to cut energy usage.',
      },
      {
        title: 'Lab 6: E-Waste Audit & AI Green IT Case Study',
        detail: 'Prepare a lifecycle/e-waste compliance audit (EPEAT/RoHS) or simulate AI-based workload scheduling for renewable energy windows.',
      },
    ],
    books: [
      'San Murugesan & G. R. Gangadharan, "Harnessing Green IT: Principles and Practices", Wiley / IEEE.',
      'Bhuvan Unhelkar, "Green IT Strategies and Applications", CRC Press.',
    ],
  },

  STM: {
    fileName: 'SPPU_TE_Comp_2024_STM_Syllabus.html',
    courseCode: 'VSE-372',
    title: 'Solar Technology and Maintenance',
    category: 'Vocational & Skill Enhancement Course (VSE)',
    semester: 'TE Computer Engineering · Semester VI (2024 NEP Pattern)',
    credits: '1 Credit',
    teachingScheme: 'Practical / Fieldwork: 2 Hrs/Week',
    examScheme: 'Term Work / CCE: 50 Marks · Total: 50 Marks',
    objectives: [
      'Safely install, wire, and commission basic solar Photovoltaic (PV) systems while measuring performance parameters.',
      'Analyze the impact of environmental factors (irradiance, temperature, shading, dust, tilt) and diagnose common faults.',
      'Build practical maintenance logs or sensor-assisted optimization mini-projects.',
    ],
    outcomes: [
      'CO1: Safely wire, install, test, and measure key metrics of basic solar PV setups.',
      'CO2: Quantify environmental and operational losses and troubleshoot common PV faults.',
      'CO3: Execute preventive maintenance checklists and efficiency / performance-ratio calculations.',
      'CO4: Design and present a practical mini-project for monitoring or optimizing solar energy yield.',
    ],
    practicals: [
      {
        title: 'Practical 1: Solar Irradiance Measurement & Rooftop Survey',
        detail: 'Measure solar irradiance using a pyranometer/lux meter at different times and angles; calculate daily energy generation for a benchmark 100W panel.',
      },
      {
        title: 'Practical 2: I–V and P–V Characteristics of Solar PV Module',
        detail: 'Plot current-voltage (I–V) and power-voltage (P–V) curves under varying resistive loads and light intensities to identify MPP.',
      },
      {
        title: 'Practical 3: Impact of Tilt Angle, Shading & Temperature',
        detail: 'Evaluate output voltage, current, and power drop caused by partial shading, dust accumulation, tilt deviation, and elevated cell temperature.',
      },
      {
        title: 'Practical 4: Charge Controller, Battery & Inverter Integration',
        detail: 'Safely wire and test MPPT/PWM charge controllers, solar batteries, and DC–AC inverters with load testing.',
      },
      {
        title: 'Practical 5: System Efficiency & Performance Ratio Calculation',
        detail: 'Compute conversion efficiency and Performance Ratio (PR) for stand-alone or grid-tied PV setups.',
      },
      {
        title: 'Practical 6: Fault Finding & Preventive Maintenance Simulation',
        detail: 'Diagnose open circuits, loose junction connections, bypass diode failures, and inverter fault codes; draft maintenance schedule.',
      },
      {
        title: 'Practical 7: Mini-Project (PV Monitoring / Optimization)',
        detail: 'Design a practical monitoring/automation solution (e.g., microcontroller/sensor-based irradiance & power logger or sun-tracking audit).',
      },
    ],
    books: [
      'Chetan Singh Solanki, "Solar Photovoltaics: Fundamentals, Technologies and Applications", PHI Learning.',
      'S. P. Sukhatme & J. K. Nayak, "Solar Energy: Principles of Thermal Collection and Storage", McGraw Hill.',
    ],
  },
};

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSyllabusHtml(spec, subjectColor) {
  const accent = subjectColor || '#38bdf8';

  const unitsHtml = spec.units
    ? `<section class="section">
        <div class="section-head">
          <h2>Syllabus Units</h2>
          <span class="mono-pill">${spec.units.length} Units</span>
        </div>
        <div class="grid-units">
          ${spec.units
            .map(
              (u) => `
            <article class="card">
              <div class="unit-top">
                <span class="unit-badge" style="border-color:${esc(accent)}55;color:${esc(accent)}">${esc(u.unit)}</span>
                <span class="hours">${esc(u.hours)}</span>
              </div>
              <h3>${esc(u.title)}</h3>
              <ul>
                ${u.topics.map((t) => `<li>${esc(t)}</li>`).join('')}
              </ul>
            </article>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  const practicalsHtml = spec.practicals
    ? `<section class="section">
        <div class="section-head">
          <h2>Practical / Laboratory Assignments</h2>
          <span class="mono-pill">${spec.practicals.length} Assignments</span>
        </div>
        <div class="grid-units">
          ${spec.practicals
            .map(
              (p) => `
            <article class="card">
              <h3>${esc(p.title)}</h3>
              <p class="muted">${esc(p.detail)}</p>
            </article>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(spec.courseCode)} · ${esc(spec.title)} — SPPU Syllabus</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #050506;
      --card: #0b0b0e;
      --surface: #111115;
      --border: rgba(255, 255, 255, 0.08);
      --text: #f4f4f5;
      --muted: #a1a1aa;
      --dim: #71717a;
      --accent: ${esc(accent)};
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      line-height: 1.55;
      padding: 24px;
    }
    .container { max-width: 960px; margin: 0 auto; display: grid; gap: 18px; }
    .hero {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px 22px;
      border-left: 3px solid var(--accent);
    }
    .eyebrow {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--dim);
      margin-bottom: 6px;
    }
    .title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    h1 { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; color: var(--text); }
    .code-badge {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      font-weight: 600;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--accent);
      padding: 3px 8px;
      border-radius: 6px;
    }
    .meta-grid {
      margin-top: 14px;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 10px;
    }
    .meta-box {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
    }
    .meta-label {
      font-family: ui-monospace, monospace;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--dim);
    }
    .meta-val { font-size: 12px; font-weight: 500; color: var(--text); margin-top: 2px; }
    .section {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
    }
    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    h2 {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--muted);
    }
    .mono-pill {
      font-family: ui-monospace, monospace;
      font-size: 11px;
      color: var(--muted);
      background: var(--surface);
      border: 1px solid var(--border);
      padding: 2px 8px;
      border-radius: 6px;
    }
    .two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; }
    .grid-units { display: grid; gap: 12px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .unit-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
    .unit-badge {
      font-family: ui-monospace, monospace;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: rgba(255,255,255,0.03);
      padding: 2px 7px;
      border-radius: 5px;
    }
    .hours { font-family: ui-monospace, monospace; font-size: 11px; color: var(--dim); }
    h3 { font-size: 14px; font-weight: 600; color: var(--text); margin-bottom: 8px; }
    ul { padding-left: 18px; display: grid; gap: 5px; }
    li { font-size: 12.5px; color: var(--muted); }
    .muted { font-size: 12.5px; color: var(--muted); }
    footer {
      text-align: center;
      font-family: ui-monospace, monospace;
      font-size: 11px;
      color: var(--dim);
      padding-top: 4px;
    }
  </style>
</head>
<body>
  <main class="container">
    <header class="hero">
      <div class="eyebrow">${esc(spec.semester)}</div>
      <div class="title-row">
        <span class="code-badge">${esc(spec.courseCode)}</span>
        <h1>${esc(spec.title)}</h1>
      </div>
      <div class="meta-grid">
        <div class="meta-box">
          <div class="meta-label">Course Type</div>
          <div class="meta-val">${esc(spec.category)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Credits</div>
          <div class="meta-val">${esc(spec.credits)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Teaching Scheme</div>
          <div class="meta-val">${esc(spec.teachingScheme)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Evaluation Scheme</div>
          <div class="meta-val">${esc(spec.examScheme)}</div>
        </div>
      </div>
    </header>

    <section class="two-col">
      <div class="section">
        <div class="section-head"><h2>Course Objectives</h2></div>
        <ul>${spec.objectives.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>
      </div>
      <div class="section">
        <div class="section-head"><h2>Course Outcomes</h2></div>
        <ul>${spec.outcomes.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>
      </div>
    </section>

    ${unitsHtml}
    ${practicalsHtml}

    <section class="section">
      <div class="section-head"><h2>Recommended Textbooks & References</h2></div>
      <ul>${spec.books.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
    </section>

    <footer>Savitribai Phule Pune University (SPPU) · TE Computer Engineering (2024 Pattern) · DayOS Study Resources</footer>
  </main>
</body>
</html>`;
}

function sanitizeSegment(str, fallback = 'item') {
  const cleaned = String(str || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/, '');
  return cleaned.slice(0, 64) || fallback;
}

function buildLabProblemStatement(spec, practical, idx) {
  return [
    `Course: ${spec.courseCode} — ${spec.title} (${spec.semester})`,
    `Evaluation: ${spec.examScheme}`,
    '',
    `Experiment / Assignment #${idx + 1}: ${practical.title}`,
    '',
    'Problem Statement:',
    practical.detail,
    '',
    'Course Objectives:',
    ...spec.objectives.map((o) => `• ${o}`),
    '',
    'Expected Course Outcomes:',
    ...spec.outcomes.map((o) => `• ${o}`),
    '',
    'Deliverables & Guidelines:',
    '• Problem definition, theoretical background, algorithm/architecture or circuit/UML diagram.',
    '• Clean implementation/observations, test cases or metric evaluation (screenshots/plots/tables).',
    '• Conclusion and timely Term Work submission.',
  ].join('\n');
}

const allSubjects = await queryAll(
  `SELECT sub.*, sem.sem_number
   FROM subjects sub
   JOIN semesters sem ON sem.id = sub.semester_id
   ORDER BY sub.user_id, sub.semester_id, sub.id`
);

let foldersCreated = 0;
let filesUpserted = 0;
let labAssignmentsUpserted = 0;
const now = new Date().toISOString();

for (const sub of allSubjects) {
  const code = String(sub.code || '').trim().toUpperCase();
  if (code === 'MENTOR') continue;

  // Ensure all 6 top-level resource folders exist for this subject
  for (const folderPath of RESOURCE_FOLDERS) {
    const res = await runSql(
      `INSERT OR IGNORE INTO subject_folders (user_id, semester_id, subject_id, folder_path, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [sub.user_id, sub.semester_id, sub.id, folderPath, now]
    );
    foldersCreated += res.changes;
  }

  const spec = SYLLABUS_DATA[code];
  if (!spec) continue;

  const html = renderSyllabusHtml(spec, sub.color);
  const buf = Buffer.from(html, 'utf8');
  const semTag = `sem-${sub.sem_number}`;
  const subTag = `${sanitizeSegment(sub.code || sub.name, 'sub')}-${sub.id}`;
  const uniqueName = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${spec.fileName}`;
  const relPath = `user-${sub.user_id}/${semTag}/${subTag}/Syllabus/${uniqueName}`;
  const note = `SPPU 2024 Pattern · ${spec.courseCode} (${spec.credits})`;

  const existing = await queryGet(
    `SELECT id, stored_path FROM subject_files
     WHERE user_id = ? AND semester_id = ? AND subject_id = ? AND folder_path = 'Syllabus' AND original_name = ?`,
    [sub.user_id, sub.semester_id, sub.id, spec.fileName]
  );

  await withTransaction(async (tx) => {
    let fileId = existing?.id;
    if (fileId) {
      await runSql(
        `UPDATE subject_files SET mime_type = 'text/html', size_bytes = ?, kind = 'resource', notes = ?, stored_path = ? WHERE id = ?`,
        [buf.length, note, relPath, fileId],
        tx
      );
      await runSql('DELETE FROM subject_file_chunks WHERE file_id = ?', [fileId], tx);
    } else {
      const info = await runSql(
        `INSERT INTO subject_files
         (user_id, semester_id, subject_id, assignment_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at)
         VALUES (?, ?, ?, NULL, 'Syllabus', ?, ?, 'text/html', ?, 'resource', ?, ?)`,
        [sub.user_id, sub.semester_id, sub.id, spec.fileName, relPath, buf.length, note, now],
        tx
      );
      fileId = info.lastInsertRowid;
    }

    let idx = 0;
    for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE_BYTES) {
      const slice = new Uint8Array(buf.subarray(offset, offset + CHUNK_SIZE_BYTES));
      await runSql(
        'INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, ?, ?)',
        [fileId, idx++, slice],
        tx
      );
    }
  });

  try {
    const absPath = path.resolve(FILES_ROOT, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, buf);
  } catch {
    // Ignore local disk cache write errors
  }

  filesUpserted++;

  // Seed all syllabus lab/practical assignments (initially unselected so user picks faculty-assigned ones)
  if (Array.isArray(spec.practicals) && spec.practicals.length > 0) {
    for (let pIdx = 0; pIdx < spec.practicals.length; pIdx++) {
      const p = spec.practicals[pIdx];
      const fullPs = buildLabProblemStatement(spec, p, pIdx);
      const existingAsg = await queryGet(
        `SELECT id FROM assignments WHERE user_id = ? AND semester_id = ? AND subject_id = ? AND title = ?`,
        [sub.user_id, sub.semester_id, sub.id, p.title]
      );
      if (existingAsg) {
        await runSql(
          `UPDATE assignments SET description = ?, syllabus_ps = ?, updated_at = ? WHERE id = ?`,
          [p.detail, fullPs, now, existingAsg.id]
        );
      } else {
        await runSql(
          `INSERT INTO assignments
           (user_id, semester_id, subject_id, title, description, assignment_type, status, priority, due_date, due_time,
            max_marks, obtained_marks, submission_url, submitted_at, notes, syllabus_ps, is_selected, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'Lab Manual', 'pending', 'medium', '', '', NULL, NULL, '', '', ?, ?, 0, ?, ?)`,
          [sub.user_id, sub.semester_id, sub.id, p.title, p.detail, `${spec.courseCode} · SPPU Syllabus`, fullPs, now, now]
        );
      }
      labAssignmentsUpserted++;
    }
  }
}

console.log(
  `Scaffolded ${foldersCreated} resource folder(s), uploaded/updated ${filesUpserted} syllabus file(s), and seeded/updated ${labAssignmentsUpserted} lab assignment(s).`
);
await closeDb();
